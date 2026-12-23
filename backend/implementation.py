from decimal import Decimal
from hashlib import sha256
import json
import os
import re
from urllib.parse import urlsplit

from fastapi import HTTPException
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field

from .economics import Estimate, calculate


class ReviewAnswer(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    amount: Decimal = Field(ge=0, le=1_000_000_000, max_digits=13, decimal_places=2)
    note: str = Field(default="", max_length=1500)


def scenario_key(finding):
    snapshot = [finding[key] for key in ("kind", "title", "excerpt", "proposal")]
    return sha256(json.dumps(snapshot, ensure_ascii=False).encode()).hexdigest()


def external_review_origin():
    url = os.getenv("IMPLEMENTATION_REVIEW_ORIGIN", "").strip()
    try:
        parts = urlsplit(url)
        if (parts.scheme == "https" and parts.hostname and not parts.username and not parts.password
                and parts.path in ("", "/") and not parts.query and not parts.fragment and parts.port in (None, 443)):
            return url.rstrip("/")
    except ValueError:
        pass
    return ""


def review_url(token, external=False):
    origin = external_review_origin()
    return f"{origin}/implementation-review#{token}" if origin or not external else None


def reserve_review(db, request, finding, token):
    db.execute("""
        INSERT INTO implementation_reviews (handoff_id, token, scenario_key, inbox_id)
        VALUES (%s, %s, %s, %s)
    """, (request.request_id, token, scenario_key(finding), request.inbox_id))


def reviews_for_document(db, current):
    rows = db.execute("""
        SELECT DISTINCT ON (r.scenario_key)
            r.scenario_key, r.amount, r.note, r.submitted_at, h.payload->'request'->>'responsible' AS responsible
        FROM implementation_reviews r JOIN automation_handoffs h ON h.request_id = r.handoff_id
        WHERE h.document_id = %s
        ORDER BY r.scenario_key, r.submitted_at DESC NULLS LAST, h.created_at DESC, h.request_id DESC
    """, (current["id"],)).fetchall()
    by_key = {row["scenario_key"]: row for row in rows}
    return {
        str(finding["id"]): {key: value for key, value in by_key[signature].items() if key != "scenario_key"}
        for finding in current["report"]["findings"]
        if (signature := scenario_key(finding)) in by_key
    }


def review_row(db, token, lock=False):
    if not re.fullmatch(r"[a-zA-Z0-9_-]{43}", token or ""):
        raise HTTPException(404, "Ссылка на оценку недействительна.")
    row = db.execute("""
        SELECT r.handoff_id, r.scenario_key, r.inbox_id, r.amount, r.note, r.submitted_at,
               h.document_id, h.payload->'request'->'preview' AS preview,
               h.payload->'request'->>'responsible' AS responsible
        FROM implementation_reviews r JOIN automation_handoffs h ON h.request_id = r.handoff_id
        WHERE r.token = %s
    """ + (" FOR UPDATE OF r" if lock else ""), (token,)).fetchone()
    if not row:
        raise HTTPException(404, "Ссылка на оценку недействительна.")
    return row


def public_review(row):
    return {key: row[key] for key in ("preview", "responsible", "amount", "note", "submitted_at")}


def accept_review(db, token, answer):
    row = review_row(db, token, lock=True)
    if row["submitted_at"] is not None:
        if row["amount"] != answer.amount or (row["note"] or "") != answer.note:
            raise HTTPException(409, "По этому поручению уже сохранена оценка.")
        return public_review(row), None
    current = db.execute("SELECT id, report, estimate FROM documents WHERE id = %s FOR UPDATE",
                         (row["document_id"],)).fetchone()
    result = db.execute("""
        UPDATE implementation_reviews SET amount = %s, note = %s, submitted_at = clock_timestamp()
        WHERE handoff_id = %s RETURNING amount, note, submitted_at
    """, (answer.amount, answer.note, row["handoff_id"])).fetchone()
    row.update(result)
    estimates = current["estimate"] or {}
    for finding in current["report"]["findings"]:
        finding_id = str(finding["id"])
        if finding_id in estimates and scenario_key(finding) == row["scenario_key"]:
            assumptions = Estimate.model_validate(estimates[finding_id]["inputs"])
            estimates[finding_id] = calculate(assumptions, answer.amount)
            db.execute("UPDATE documents SET estimate = %s WHERE id = %s", (Jsonb(estimates), current["id"]))
            break
    return public_review(row), row["handoff_id"] if row["inbox_id"] else None
