"""Server-only credentials, per-task routing and auditable OpenRouter spending."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import json
import os
import re
from time import monotonic

import httpx
from fastapi import APIRouter, HTTPException, Response
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field, ValidationError

from .storage import connect

router = APIRouter(prefix="/api/llm", tags=["LLM"])
BASE = "https://openrouter.ai/api/v1"
TASKS = {"analysis": "Анализ регламента", "diagrams": "Схемы AS-IS / TO-BE",
         "clarification": "Ответы и данные для расчёта", "vision": "Фотографии и скриншоты",
         "specification": "ТЗ для Codex / Claude", "priority": "Оценка приоритета"}


class LLMError(ValueError):
    pass


class ResponseFormatError(LLMError):
    pass


def accounts():
    """Only environment variable names belong in the JSON configuration."""
    try:
        raw = json.loads(os.getenv("OPENROUTER_ACCOUNTS", "[]"))
        if not isinstance(raw, list) or len(raw) > 20:
            raise ValueError()
        result = []
        for item in raw:
            account_id = item["id"]
            key_env = item["key_env"]
            if account_id == "local" or not re.fullmatch(r"[a-zA-Z0-9_-]{1,60}", account_id) or not re.fullmatch(r"[A-Z][A-Z0-9_]{0,100}", key_env):
                raise ValueError()
            if any(previous["id"] == account_id for previous in result):
                raise ValueError()
            credit_env = item.get("credits_key_env", key_env)
            if not re.fullmatch(r"[A-Z][A-Z0-9_]{0,100}", credit_env):
                raise ValueError()
            result.append({"id": account_id, "name": str(item.get("name", account_id))[:100],
                           "key_env": key_env, "credits_key_env": credit_env})
        if not result and os.getenv("OPENROUTER_API_KEY"):
            result = [{"id": "main", "name": "OpenRouter", "key_env": "OPENROUTER_API_KEY",
                       "credits_key_env": "OPENROUTER_CREDITS_KEY" if os.getenv("OPENROUTER_CREDITS_KEY") else "OPENROUTER_API_KEY"}]
        return result
    except (ValueError, KeyError, TypeError):
        raise LLMError("Проверьте OPENROUTER_ACCOUNTS в .env: ожидается список подключений с уникальными id и key_env.") from None


def credential(account, credits=False):
    key = os.getenv(account["credits_key_env"], "").strip() if credits else ""
    key = key or os.getenv(account["key_env"], "").strip()
    if not key:
        raise LLMError("Ключ подключения не заполнен в .env. После изменения перезапустите приложение.")
    return {"Authorization": "Bearer " + key}


def number(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        result = Decimal(str(value))
        return result if result.is_finite() and result >= 0 else None
    except (InvalidOperation, ValueError):
        return None


def fetch_models(account):
    response = httpx.get(BASE + "/models/user", headers=credential(account), timeout=20)
    response.raise_for_status()
    return [{"id": item["id"], "name": item.get("name", item["id"]),
             "context_length": item.get("context_length"), "pricing": item.get("pricing") or {},
             "created": item.get("created"),
             "supported_parameters": item.get("supported_parameters", []),
             "input_modalities": (item.get("architecture") or {}).get("input_modalities", ["text"])}
            for item in response.json()["data"]
            if "text" in (item.get("architecture") or {}).get("output_modalities", ["text"])]


def inspect_account(account):
    result = {"id": account["id"], "name": account["name"], "configured": bool(os.getenv(account["key_env"], "").strip()),
              "models": [], "balance": None, "limit_remaining": None, "key_usage": None,
              "errors": [], "updated_at": datetime.now(timezone.utc).isoformat()}
    if not result["configured"]:
        result["errors"].append("Заполните ключ в .env и перезапустите приложение.")
        return result
    try:
        result["models"] = fetch_models(account)
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        result["errors"].append("Не удалось загрузить доступные модели OpenRouter.")
    try:
        response = httpx.get(BASE + "/key", headers=credential(account), timeout=15)
        response.raise_for_status()
        data = response.json()["data"]
        result["limit_remaining"] = number(data.get("limit_remaining"))
        result["key_usage"] = number(data.get("usage"))
        result["limit_reset"] = data.get("limit_reset")
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        result["errors"].append("Не удалось получить расход и остаток лимита ключа.")
    try:
        response = httpx.get(BASE + "/credits", headers=credential(account, credits=True), timeout=15)
        response.raise_for_status()
        data = response.json()["data"]
        credits, usage = number(data.get("total_credits")), number(data.get("total_usage"))
        if credits is not None and usage is not None:
            result["balance"] = credits - usage
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        result["errors"].append("Баланс аккаунта недоступен: нужен ключ с правом чтения credits. Лимит ключа показан отдельно.")
    return result


def selections():
    with connect() as db:
        row = db.execute("SELECT value FROM app_settings WHERE name = 'llm_tasks'").fetchone()
    return row["value"] if row else {}


def selection(task):
    saved = selections()
    if task in saved:
        return saved[task]
    if task == "priority" and saved.get("specification"):
        return saved["specification"]
    if task in {"clarification", "vision", "specification", "priority"} and saved.get("analysis"):
        return saved["analysis"]
    # Preserve existing Ollama installations until an explicit task choice is saved.
    if os.getenv("OLLAMA_URL") and os.getenv("OLLAMA_MODEL"):
        return {"account_id": "local", "model": os.environ["OLLAMA_MODEL"]}
    return None


def usage_summary():
    with connect() as db:
        return db.execute("""
            SELECT account_id, model, task, count(*) AS requests,
                   count(*) FILTER (WHERE status <> 'ok') AS failures,
                   coalesce(sum(prompt_tokens), 0) AS prompt_tokens,
                   coalesce(sum(completion_tokens), 0) AS completion_tokens,
                   coalesce(sum(cost), 0) AS known_cost,
                   count(*) FILTER (WHERE cost IS NULL) AS unknown_cost_requests,
                   coalesce(sum(cost) FILTER (WHERE created_at >= now() - interval '1 hour'), 0) AS last_hour_cost,
                   count(*) FILTER (WHERE cost IS NULL AND created_at >= now() - interval '1 hour') AS last_hour_unknown,
                   CASE WHEN count(*) FILTER (WHERE created_at >= now() - interval '1 hour') >= 2
                             AND count(*) FILTER (WHERE cost IS NULL AND created_at >= now() - interval '1 hour') = 0
                     THEN coalesce(sum(cost) FILTER (WHERE created_at >= now() - interval '1 hour'), 0)
                       * 3600 / greatest(300, extract(epoch FROM now() - min(created_at)
                           FILTER (WHERE created_at >= now() - interval '1 hour')))
                     ELSE NULL END AS hourly_projection
            FROM llm_usage GROUP BY account_id, model, task ORDER BY account_id, model, task
        """).fetchall()


@router.get("/settings")
def settings(response: Response):
    response.headers["Cache-Control"] = "no-store"
    try:
        configured = accounts()
        error = ""
    except LLMError as failure:
        configured, error = [], str(failure)
    # Listing metadata and credits never invokes a paid completion.
    with ThreadPoolExecutor(max_workers=4) as executor:
        public = list(executor.map(inspect_account, configured))
    return {"accounts": public, "tasks": TASKS,
            "selections": {task: selection(task) for task in TASKS}, "usage": usage_summary(),
            "local_model": os.getenv("OLLAMA_MODEL") if os.getenv("OLLAMA_URL") else None,
            "config_error": error}


class Choice(BaseModel):
    account_id: str = Field(max_length=60)
    model: str = Field(min_length=1, max_length=200)


class TaskChoices(BaseModel):
    analysis: Choice | None = None
    diagrams: Choice | None = None
    clarification: Choice | None = None
    vision: Choice | None = None
    specification: Choice | None = None
    priority: Choice | None = None


@router.put("/settings")
def save_settings(choices: TaskChoices):
    try:
        configured = {item["id"]: item for item in accounts()}
        catalogs = {}
        for task, choice in ((task, getattr(choices, task)) for task in TASKS):
            if choice is None:
                continue
            if choice.account_id == "local":
                if not os.getenv("OLLAMA_URL") or choice.model != os.getenv("OLLAMA_MODEL"):
                    raise LLMError("Локальная модель не настроена.")
                continue
            if choice.account_id not in configured:
                raise LLMError("Подключение не найдено в .env.")
            if choice.account_id not in catalogs:
                catalogs[choice.account_id] = {item["id"]: item for item in fetch_models(configured[choice.account_id])}
            if choice.model not in catalogs[choice.account_id]:
                raise LLMError("Модель недоступна для выбранного ключа. Обновите список моделей.")
            if task == "vision" and "image" not in catalogs[choice.account_id][choice.model]["input_modalities"]:
                raise LLMError("Для изображений нужна модель с поддержкой image.")
    except (LLMError, httpx.HTTPError, KeyError, TypeError, ValueError):
        raise HTTPException(422, "Не удалось проверить выбранные модели. Проверьте подключения и обновите список.") from None
    value = choices.model_dump(mode="json")
    with connect() as db:
        db.execute("""INSERT INTO app_settings (name, value) VALUES ('llm_tasks', %s)
                      ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value""", (Jsonb(value),))
    return {"selections": value}


def record_usage(config, task, document_id, usage, status, elapsed):
    # Do not store API keys, prompts, source documents or model answers in the ledger.
    with connect() as db:
        db.execute("""INSERT INTO llm_usage
            (account_id, model, task, document_id, prompt_tokens, completion_tokens, cost, status, duration_ms)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            (config["account_id"], config["model"], task, document_id,
             usage.get("prompt_tokens"), usage.get("completion_tokens"), number(usage.get("cost")), status, elapsed))


def complete(task, config, schema, messages, document_id=None):
    started, usage, status = monotonic(), {}, "error"
    try:
        if config["account_id"] == "local":
            local_messages = []
            for message in messages:
                if isinstance(message["content"], list):
                    local_messages.append({"role": message["role"],
                        "content": "\n".join(part["text"] for part in message["content"] if part["type"] == "text"),
                        "images": [part["image_url"]["url"].split(",", 1)[1] for part in message["content"] if part["type"] == "image_url"]})
                else:
                    local_messages.append(message)
            response = httpx.post(os.environ["OLLAMA_URL"].rstrip("/") + "/api/chat", json={
                "model": config["model"], "stream": False, "format": schema.model_json_schema(),
                "options": {"temperature": 0, "num_ctx": 8192}, "messages": local_messages,
            }, timeout=120)
            response.raise_for_status()
            data = response.json()
            usage = {"prompt_tokens": data.get("prompt_eval_count"), "completion_tokens": data.get("eval_count"), "cost": 0}
            result = schema.model_validate_json(data["message"]["content"])
        else:
            account = next((item for item in accounts() if item["id"] == config["account_id"]), None)
            if account is None:
                raise LLMError("Подключение удалено из .env.")
            # Schema in the prompt plus validation also works for models without native strict JSON schema.
            messages = [{"role": "system", "content": "Верни только JSON по схеме: " + json.dumps(schema.model_json_schema(), ensure_ascii=False)}, *messages]
            response = httpx.post(BASE + "/chat/completions", headers=credential(account), json={
                "model": config["model"], "messages": messages, "stream": False,
                "max_tokens": 6000,
            }, timeout=120)
            response.raise_for_status()
            data = response.json()
            usage = data.get("usage") or {}
            if data["choices"][0].get("finish_reason") == "length":
                raise LLMError("Ответ модели обрезан по лимиту токенов.")
            content = data["choices"][0]["message"]["content"].strip()
            if content.startswith("```"):
                content = re.sub(r"^```(?:json)?\s*|\s*```$", "", content)
            result = schema.model_validate_json(content)
        status = "ok"
        return result
    except ValidationError as error:
        failures = error.errors(include_input=False, include_context=False, include_url=False)[:3]
        fields = "; ".join((".".join(map(str, item['loc'])) or "JSON") + ": " + item['type'] for item in failures)
        raise ResponseFormatError("Ответ модели не соответствует формату: " + fields) from None
    except (httpx.HTTPError, ValueError, KeyError, TypeError, IndexError, AttributeError):
        raise LLMError("Модель недоступна или вернула неподходящий ответ. Проверьте ключ, баланс и выбор модели.") from None
    finally:
        record_usage(config, task, document_id, usage, status, int((monotonic() - started) * 1000))
