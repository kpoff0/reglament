import json
import logging
import os
import re
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from .llm_monitoring import active_budget_alert
from .storage import connect


router = APIRouter(prefix="/api/review-notifications")
log = logging.getLogger(__name__)


def push_config():
    public_key = os.getenv("WEB_PUSH_PUBLIC_KEY", "").strip().rstrip("=")
    private_key = os.getenv("WEB_PUSH_PRIVATE_KEY", "").strip()
    subject = os.getenv("WEB_PUSH_SUBJECT", "").strip()
    if re.fullmatch(r"[a-zA-Z0-9_-]{87}", public_key) and private_key and subject.startswith(("mailto:", "https://")):
        return public_key, private_key, subject
    return None


class SubscriptionKeys(BaseModel):
    p256dh: str = Field(pattern=r"^[a-zA-Z0-9_-]{87}=?$")
    auth: str = Field(pattern=r"^[a-zA-Z0-9_-]{22}={0,2}$")


class Subscription(BaseModel):
    endpoint: str = Field(min_length=12, max_length=2048)
    keys: SubscriptionKeys


def allowed_endpoint(endpoint):
    try:
        u = urlsplit(endpoint)
        host = u.hostname or ""
        known = (host in {"fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"}
                 or host.endswith((".notify.windows.com", ".push.services.mozilla.com", ".push.apple.com")))
        return (u.scheme == "https" and known and u.port in (None, 443) and u.path.startswith("/")
                and not u.username and not u.password and not u.fragment)
    except ValueError:
        return False


@router.get("")
def inbox(x_reglament_inbox: UUID = Header()):
    with connect() as db:
        items = db.execute("""
            SELECT r.handoff_id, r.amount, r.submitted_at, r.read_at, h.document_id,
                   h.payload->'request'->'preview'->>'title' AS title
            FROM implementation_reviews r JOIN automation_handoffs h ON h.request_id = r.handoff_id
            WHERE r.inbox_id = %s AND r.submitted_at IS NOT NULL
            ORDER BY r.submitted_at DESC LIMIT 25
        """, (x_reglament_inbox,)).fetchall()
        budget_alert = active_budget_alert(db)
    config = push_config()
    return {"items": items, "push_public_key": config[0] if config else None, "llm_budget_alert": budget_alert}


@router.put("/read")
def read_notices(x_reglament_inbox: UUID = Header()):
    with connect() as db:
        db.execute("""
            UPDATE implementation_reviews SET read_at = now()
            WHERE inbox_id = %s AND submitted_at IS NOT NULL AND read_at IS NULL
        """, (x_reglament_inbox,))
    return {"ok": True}


@router.put("/subscription")
def subscribe(subscription: Subscription, x_reglament_inbox: UUID = Header()):
    if not push_config():
        raise HTTPException(409, "Браузерные пуши не настроены.")
    if not allowed_endpoint(subscription.endpoint):
        raise HTTPException(422, "Пуш-сервис этого браузера не поддерживается.")
    with connect() as db:
        db.execute("""
            INSERT INTO review_push_subscriptions (inbox_id, endpoint, subscription)
            VALUES (%s, %s, %s)
            ON CONFLICT (inbox_id, endpoint) DO UPDATE SET subscription = excluded.subscription
        """, (x_reglament_inbox, subscription.endpoint, Jsonb(subscription.model_dump())))
    return {"ok": True}


def publish(handoff_id):
    config = push_config()
    if not config:
        return
    from pywebpush import WebPushException, webpush
    from requests import Session
    from requests.exceptions import RequestException

    class PushSession(Session):
        def request(self, method, url, **kwargs):
            kwargs["allow_redirects"] = False
            return super().request(method, url, **kwargs)

    with connect() as db:
        recipients = db.execute("""
            SELECT h.document_id, r.inbox_id, s.endpoint, s.subscription
            FROM implementation_reviews r JOIN automation_handoffs h ON h.request_id = r.handoff_id
            JOIN review_push_subscriptions s ON s.inbox_id = r.inbox_id
            WHERE r.handoff_id = %s AND r.submitted_at IS NOT NULL
        """, (handoff_id,)).fetchall()
    with PushSession() as session:
        session.trust_env = False
        for row in recipients:
            if not allowed_endpoint(row["endpoint"]):
                continue
            try:
                webpush(subscription_info=row["subscription"],
                        data=json.dumps({"documentId": row["document_id"], "notificationId": str(handoff_id)}),
                        vapid_private_key=config[1], vapid_claims={"sub": config[2]},
                        ttl=86400, timeout=8, requests_session=session)
            except WebPushException as error:
                if error.response is not None and error.response.status_code in (404, 410):
                    with connect() as db:
                        db.execute("DELETE FROM review_push_subscriptions WHERE inbox_id = %s AND endpoint = %s",
                                   (row["inbox_id"], row["endpoint"]))
                else:
                    log.warning("Browser push not accepted for review %s", handoff_id)
            except (RequestException, OSError, ValueError):
                log.warning("Browser push unavailable for review %s", handoff_id)
