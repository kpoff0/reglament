from email.errors import HeaderParseError
from email.headerregistry import Address
from email.message import EmailMessage
import os
import re
from secrets import token_urlsafe
import smtplib
import ssl
from typing import Annotated
from uuid import UUID

from fastapi import HTTPException
import httpx
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from .implementation import external_review_origin, reserve_review, review_url
from .sources import SourceError, bitrix_webhook
from .storage import connect


CHANNELS = {"bitrix": "Битрикс24", "telegram": "Telegram", "email": "Почта"}
CHAT_ID = re.compile(r"-?[1-9][0-9]{0,15}")
USERNAME = re.compile(r"@[a-zA-Z0-9_]{3,32}")
BITRIX_ID = re.compile(r"[1-9][0-9]{0,9}")
TIMEOUT = 10


class Contact(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    name: str = Field(min_length=1, max_length=120)
    bitrix: str = Field(default="", max_length=10)
    telegram: str = Field(default="", max_length=64)
    telegram_username: str = Field(default="", max_length=33)
    email: str = Field(default="", max_length=254)


class Preview(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=3000)


class HandoffRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    request_id: UUID
    inbox_id: UUID | None = None
    internal: bool = False
    responsible: str = Field(default="", max_length=120)
    bitrix: str = Field(default="", max_length=10)
    telegram: str = Field(default="", max_length=64)
    email: str = Field(default="", max_length=254)
    preview: Preview


class DeliveryRejected(Exception):
    pass


def address(value):
    if any(ord(char) < 33 or ord(char) > 126 for char in value):
        raise ValueError("Введите один email формата name@example.com.")
    try:
        parsed = Address(addr_spec=value)
    except (ValueError, HeaderParseError) as error:
        raise ValueError("Введите один email формата name@example.com.") from error
    if not parsed.username or not parsed.domain or "." not in parsed.domain:
        raise ValueError("Введите один email формата name@example.com.")
    return parsed.addr_spec


def contacts():
    try:
        configured = TypeAdapter(Annotated[list[Contact], Field(max_length=100)]).validate_json(
            os.getenv("HANDOFF_CONTACTS", "[]")
        )
        aliases = set()
        for contact in configured:
            if contact.bitrix and not BITRIX_ID.fullmatch(contact.bitrix):
                raise ValueError
            if contact.email:
                contact.email = address(contact.email)
            if contact.telegram and not CHAT_ID.fullmatch(contact.telegram):
                raise ValueError
            if contact.telegram_username:
                alias = contact.telegram_username.lower()
                if not contact.telegram or not USERNAME.fullmatch(alias) or alias in aliases:
                    raise ValueError
                aliases.add(alias)
        return configured, None
    except ValueError:
        return [], "Проверьте HANDOFF_CONTACTS. Справочник ответственных недоступен."


def settings():
    config = {}
    webhook = os.getenv("BITRIX_TASK_WEBHOOK", "").strip()
    if webhook:
        try:
            _, config["bitrix"] = bitrix_webhook(webhook)
        except SourceError:
            pass
    token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    if re.fullmatch(r"[0-9]+:[a-zA-Z0-9_-]{20,}", token):
        config["telegram"] = token
    host = os.getenv("SMTP_HOST", "").strip()
    user = os.getenv("SMTP_USER", "")
    password = os.getenv("SMTP_PASSWORD", "")
    mode = os.getenv("SMTP_MODE", "starttls").lower().strip()
    if host and mode in {"starttls", "ssl"} and bool(user) == bool(password):
        try:
            sender = address(os.getenv("SMTP_FROM", "").strip())
            port = int(os.getenv("SMTP_PORT") or ("465" if mode == "ssl" else "587"))
            if 1 <= port <= 65535:
                config["email"] = (host, port, mode, sender, user, password)
        except ValueError:
            pass
    return config


def preview(document, finding):
    title = " ".join(f"Автоматизация: {finding['title']}".splitlines())[:200]
    lines = [
        f"Регламент: {document['name'][:300]}",
        f"Сценарий: {finding['title']}",
        "",
        f"Проблема: {finding['risk']}",
        f"Предложение: {finding['proposal']}",
    ]
    estimate = document["estimate"].get(str(finding["id"]))
    if estimate:
        lines += [
            "",
            f"Потенциальная экономия: {estimate['hours']:g} ч/мес.",
            f"Чистый эффект по введённым данным: {estimate['net']:g} ₽/мес.",
        ]
    return {"title": title, "body": "\n".join(lines)}


def resolve(request, config):
    recipients = {channel: getattr(request, channel) for channel in CHANNELS if getattr(request, channel)}
    if request.internal:
        if recipients:
            raise HTTPException(422, "Для поручения по ссылке уберите получателей внешних каналов.")
        return {}
    if not recipients:
        raise HTTPException(422, "Выберите хотя бы один канал и укажите получателя.")
    if any(channel not in config for channel in recipients):
        raise HTTPException(422, "Один из выбранных каналов не настроен.")
    if "bitrix" in recipients and not BITRIX_ID.fullmatch(recipients["bitrix"]):
        raise HTTPException(422, "В Битрикс24 укажите числовой ID сотрудника.")
    if telegram := recipients.get("telegram"):
        if USERNAME.fullmatch(telegram):
            configured, _ = contacts()
            telegram = next(
                (person.telegram for person in configured if person.telegram_username.lower() == telegram.lower()), ""
            )
        if not CHAT_ID.fullmatch(telegram):
            raise HTTPException(422, "Укажите chat_id Telegram или @username из справочника.")
        recipients["telegram"] = telegram
    if "email" in recipients:
        try:
            recipients["email"] = address(recipients["email"])
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
    return recipients


def provider_response(response):
    if 400 <= response.status_code < 500:
        raise DeliveryRejected
    response.raise_for_status()
    result = response.json()
    if not isinstance(result, dict):
        raise ValueError("Unexpected provider response")
    if "error" in result or result.get("ok") is False:
        raise DeliveryRejected
    return result


def reference(value):
    if not isinstance(value, (int, str)) or not re.fullmatch(r"[1-9][0-9]*", str(value)):
        raise ValueError("Provider did not return an ID")
    return str(value)


def deliver(channel, config, recipient, title, body):
    if channel == "bitrix":
        # Bitrix descriptions support BBCode. Treat document-derived text as text.
        description = body.replace("[", "［").replace("]", "］")
        result = provider_response(httpx.post(
            config + "/tasks.task.add.json",
            json={"fields": {"TITLE": title, "DESCRIPTION": description, "RESPONSIBLE_ID": int(recipient)}},
            timeout=TIMEOUT, trust_env=False,
        ))
        return reference(result["result"]["task"]["id"])
    if channel == "telegram":
        result = provider_response(httpx.post(
            f"https://api.telegram.org/bot{config}/sendMessage",
            json={"chat_id": int(recipient), "text": f"{title}\n\n{body}",
                  "link_preview_options": {"is_disabled": True}},
            timeout=TIMEOUT, trust_env=False,
        ))
        return reference(result["result"]["message_id"])
    host, port, mode, sender, user, password = config
    context = ssl.create_default_context()
    message = EmailMessage()
    message["From"] = sender
    message["To"] = recipient
    message["Subject"] = " ".join(title.splitlines())
    message.set_content(body)
    if mode == "ssl":
        client = smtplib.SMTP_SSL(host, port, timeout=TIMEOUT, context=context)
    else:
        client = smtplib.SMTP(host, port, timeout=TIMEOUT)
    try:
        if mode == "starttls":
            client.starttls(context=context)
        if user:
            client.login(user, password)
        client.send_message(message)
    finally:
        client.close()
    return None


def attempt(channel, config, recipient, title, body):
    try:
        reference = deliver(channel, config, recipient, title, body)
    except (DeliveryRejected, smtplib.SMTPResponseException, smtplib.SMTPRecipientsRefused,
            smtplib.SMTPNotSupportedError, httpx.ConnectError, httpx.ConnectTimeout, ssl.SSLCertVerificationError):
        return {"status": "failed", "message": f"{CHANNELS[channel]} отклонил запрос или недоступен. Проверьте настройки и получателя."}
    except (httpx.HTTPError, smtplib.SMTPException, OSError, TypeError, KeyError, ValueError):
        return {"status": "unknown", "message": "Ответ не подтверждён. Проверьте канал перед повторной отправкой."}
    return {"status": "sent", "reference": reference}


def saved_handoff(db, request_id):
    return db.execute(
        "SELECT request_id, document_id, finding_id, payload, delivery, created_at "
        "FROM automation_handoffs WHERE request_id = %s",
        (request_id,),
    ).fetchone()


def public_handoff(row):
    token = row["payload"].get("review_token")
    return {
        "request_id": row["request_id"], "created_at": row["created_at"],
        "responsible": row["payload"]["request"]["responsible"],
        "recipients": row["payload"]["recipients"], "delivery": row["delivery"],
        "review_url": review_url(token) if token else None,
    }


def previously_saved(db, document_id, finding_id, request):
    previous = saved_handoff(db, request.request_id)
    if previous:
        saved = HandoffRequest(request_id=request.request_id, **previous["payload"]["request"])
    if previous and (
        previous["document_id"] != document_id
        or previous["finding_id"] != finding_id
        or saved != request
    ):
        raise HTTPException(409, "Номер отправки уже используется для другого поручения.")
    return previous


def reserve(db, document, finding, request, config):
    outgoing = preview(document, finding)
    if outgoing != request.preview.model_dump():
        raise HTTPException(409, "Сценарий или расчёт изменился. Откройте форму отправки заново.")
    recipients = resolve(request, config)
    token = token_urlsafe(32)
    payload = {"request": request.model_dump(mode="json", exclude={"request_id"}), "recipients": recipients,
               "review_token": token}
    pending = {channel: {"status": "pending"} for channel in recipients}
    created = db.execute("""
        INSERT INTO automation_handoffs (request_id, document_id, finding_id, payload, delivery)
        VALUES (%s, %s, %s, %s, %s)
        ON CONFLICT (request_id) DO NOTHING
        RETURNING request_id
    """, (request.request_id, document["id"], finding["id"], Jsonb(payload), Jsonb(pending))).fetchone()
    if created:
        reserve_review(db, request, finding, token)
        return recipients, token
    return None


def dispatch(request, recipients, config, token):
    body = request.preview.body
    if external_review_origin():
        body += f"\n\nОценить стоимость внедрения: {review_url(token, external=True)}"
    for channel, recipient in recipients.items():
        result = attempt(channel, config[channel], recipient, request.preview.title, body)
        with connect() as db:
            db.execute("""
                UPDATE automation_handoffs SET delivery = jsonb_set(delivery, ARRAY[%s::text], %s)
                WHERE request_id = %s
            """, (channel, Jsonb(result), request.request_id))
