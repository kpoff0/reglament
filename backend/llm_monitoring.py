"""Read usage from the local ledger without calling a model provider."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Response
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from .storage import connect


router = APIRouter(prefix="/api/llm/monitoring", tags=["LLM"])

ERROR_REASONS = {
    "truncated": "Ответ обрезан по лимиту токенов",
    "invalid_format": "Ответ модели не прошёл проверку формата",
    "invalid_response": "Неожиданный формат ответа провайдера",
    "timeout": "Провайдер не ответил вовремя",
    "connection": "Ошибка соединения с провайдером",
}
HTTP_REASONS = {
    400: "Провайдер отклонил параметры запроса",
    401: "Провайдер отклонил авторизацию",
    402: "Провайдер требует оплату или пополнение баланса",
    403: "Провайдер запретил доступ",
    404: "Модель или адрес запроса недоступны",
    429: "Провайдер ограничил частоту запросов",
}


def failure_reason(code, status):
    if code == "http_error":
        if status is not None and 500 <= status < 600:
            return "Сбой на стороне провайдера"
        return HTTP_REASONS.get(status, "Провайдер отклонил запрос")
    return ERROR_REASONS.get(code, "Причина не сохранена")


class Limit(BaseModel):
    limit_usd: Decimal | None = Field(gt=0, le=1_000_000, decimal_places=6)


def daily_limit(db):
    row = db.execute("SELECT value FROM app_settings WHERE name = 'llm_daily_limit'").fetchone()
    return Decimal(row["value"]) if row else None


def budget_status(db, now, limit):
    totals = db.execute("""
        SELECT coalesce(sum(cost), 0) AS spent_usd,
               count(*) FILTER (WHERE cost IS NULL) AS unknown_cost_requests
        FROM llm_usage WHERE created_at > %s AND created_at <= %s
    """, (now - timedelta(days=1), now)).fetchone()
    return {**totals, "limit_usd": limit, "exceeded": limit is not None and totals["spent_usd"] > limit}


def active_budget_alert(db):
    limit = daily_limit(db)
    if limit is None:
        return None
    budget = budget_status(db, datetime.now(timezone.utc), limit)
    return budget if budget["exceeded"] else None


@router.put("/limit")
def save_limit(request: Limit):
    with connect() as db:
        limit = request.limit_usd
        if limit is None:
            db.execute("DELETE FROM app_settings WHERE name = 'llm_daily_limit'")
        else:
            db.execute("""INSERT INTO app_settings (name, value) VALUES ('llm_daily_limit', %s)
                           ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value""", (Jsonb(str(limit)),))
        return budget_status(db, datetime.now(timezone.utc), limit)


@router.get("")
def monitoring(response: Response, days: Literal["1", "7", "30"] = "7"):
    response.headers["Cache-Control"] = "no-store"
    now = datetime.now(timezone.utc)
    hourly = days == "1"
    step = timedelta(hours=1) if hourly else timedelta(days=1)
    current = now.replace(hour=now.hour if hourly else 0, minute=0, second=0, microsecond=0)
    start = current - step * (23 if hourly else int(days) - 1)
    with connect() as db:
        series = db.execute("""
            WITH totals AS (
                SELECT date_bin(%s, created_at, %s) AS bucket,
                       sum(cost) AS spent_usd, count(*) AS requests,
                       count(*) FILTER (WHERE status = 'error') AS failures,
                       count(*) FILTER (WHERE cost IS NULL) AS unknown_cost_requests
                FROM llm_usage WHERE created_at >= %s AND created_at <= %s GROUP BY bucket
            )
            SELECT buckets.bucket, coalesce(totals.spent_usd, 0) AS spent_usd,
                   coalesce(totals.requests, 0) AS requests, coalesce(totals.failures, 0) AS failures,
                   coalesce(totals.unknown_cost_requests, 0) AS unknown_cost_requests
            FROM generate_series(%s::timestamptz, %s::timestamptz, %s::interval) AS buckets(bucket)
            LEFT JOIN totals USING (bucket) ORDER BY buckets.bucket
        """, (step, start, start, now, start, current, step)).fetchall()
        failures = db.execute("""
            SELECT id, created_at, account_id, model, task, document_id, cost, duration_ms, error_code, provider_status
            FROM llm_usage WHERE status = 'error' AND created_at >= %s AND created_at <= %s
            ORDER BY created_at DESC, id DESC LIMIT 50
        """, (start, now)).fetchall()
        budget = budget_status(db, now, daily_limit(db))
    return {"series": series, "budget": budget, "failures": [
        {**row, "reason": failure_reason(row["error_code"], row["provider_status"])} for row in failures
    ]}
