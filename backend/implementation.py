from decimal import Decimal
from hashlib import sha256
import json
import os
import re
from secrets import token_hex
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
    return finding.get("stable_key") or legacy_scenario_key(finding)


def legacy_scenario_key(finding):
    snapshot = [finding[key] for key in ("kind", "title", "excerpt", "proposal")]
    if finding.get("source_kind") == "image":
        snapshot.extend(["image", finding.get("visual_id", "")])
    return sha256(json.dumps(snapshot, ensure_ascii=False).encode()).hexdigest()


def reconcile_scenarios(previous, incoming):
    """Retain legacy keys and only match a rephrasing when its evidence is unambiguous."""
    def evidence(item):
        return item["kind"], item.get("source_kind", "text"), item.get("visual_id"), " ".join(item["excerpt"].split())

    old_by_key = {scenario_key(item): item for item in previous}
    fingerprints = {key: legacy_scenario_key(item) for key, item in old_by_key.items()}
    candidates = {key: [item for item in incoming if evidence(item) == evidence(old)] for key, old in old_by_key.items()}
    used = set()
    for item in incoming:
        fingerprint = legacy_scenario_key(item)
        matches = [key for key, value in fingerprints.items() if value == fingerprint]
        if len(matches) == 1 and matches[0] not in used:
            item["stable_key"] = matches[0]
            used.add(matches[0])
    for item in incoming:
        if item.get("stable_key"):
            continue
        matches = [key for key, group in candidates.items() if key not in used and len(group) == 1 and group[0] is item]
        key = matches[0] if len(matches) == 1 else token_hex(32)
        item["stable_key"] = key
        used.add(key)


def reconcile_report(db, document_id, previous, report):
    """Preserve inactive scenarios and restore their calculations when evidence reappears."""
    archived = {row["scenario_key"]: row for row in db.execute(
        "SELECT scenario_key, snapshot, estimate FROM scenario_archive WHERE document_id = %s", (document_id,)).fetchall()}
    active = {scenario_key(item): item for item in previous["report"]["findings"]}
    history = [row["snapshot"] for key, row in archived.items() if key not in active]
    reconcile_scenarios(history + list(active.values()), report["findings"])
    current = {scenario_key(item): item for item in report["findings"]}
    for key in active.keys() - current.keys():
        snapshot = {name: value for name, value in active[key].items() if name != "signature"}
        saved = previous["estimate"].get(str(snapshot["id"]))
        db.execute("""INSERT INTO scenario_archive (document_id, scenario_key, snapshot, estimate) VALUES (%s,%s,%s,%s)
                      ON CONFLICT (document_id, scenario_key) DO UPDATE SET snapshot=EXCLUDED.snapshot, estimate=EXCLUDED.estimate""",
                   (document_id, key, Jsonb(snapshot), Jsonb(saved) if saved is not None else None))
    retained = {}
    for key, item in current.items():
        saved = previous["estimate"].get(str(active[key]["id"])) if key in active else archived.get(key, {}).get("estimate")
        if saved is not None:
            retained[str(item["id"])] = saved
    restored = list(current.keys() & archived.keys())
    if restored:
        db.execute("DELETE FROM scenario_archive WHERE document_id = %s AND scenario_key = ANY(%s)", (document_id, restored))
    return retained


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


def review_rows(db, document_ids):
    return db.execute("""
        SELECT DISTINCT ON (h.document_id, r.scenario_key)
            h.document_id, r.scenario_key, r.amount, r.note, r.submitted_at,
            h.payload->'request'->>'responsible' AS responsible,
            FIRST_VALUE(h.created_at) OVER latest AS latest_created_at,
            FIRST_VALUE(r.submitted_at) OVER latest AS latest_submitted_at,
            FIRST_VALUE(h.payload->'request'->>'responsible') OVER latest AS latest_responsible
        FROM implementation_reviews r JOIN automation_handoffs h ON h.request_id = r.handoff_id
        WHERE h.document_id = ANY(%s)
        WINDOW latest AS (PARTITION BY h.document_id, r.scenario_key ORDER BY h.created_at DESC, h.request_id DESC)
        ORDER BY h.document_id, r.scenario_key, r.submitted_at DESC NULLS LAST, h.created_at DESC, h.request_id DESC
    """, (document_ids,)).fetchall()


def scenario_reviews(findings, by_key):
    return [
        (finding, by_key[signature]) for finding in findings
        if (signature := scenario_key(finding)) in by_key
    ]


def reviews_for_document(db, current):
    rows = review_rows(db, [current["id"]])
    by_key = {row["scenario_key"]: row for row in rows}
    return {
        str(finding["id"]): {key: row[key] for key in ("amount", "note", "submitted_at", "responsible")}
        for finding, row in scenario_reviews(current["report"]["findings"], by_key)
    }


def board_reviews(db, documents):
    if not documents:
        return {}
    by_document = {}
    for row in review_rows(db, [doc["id"] for doc in documents]):
        by_document.setdefault(row["document_id"], {})[row["scenario_key"]] = row

    summaries = {}
    for doc in documents:
        history = by_document.get(doc["id"])
        if not history:
            continue
        current = scenario_reviews(doc["review_findings"], history)
        if not current:
            continue
        # A document still in review belongs in the pending lane even if another scenario is priced.
        finding, review = max(current, key=lambda item: (
            item[1]["latest_submitted_at"] is None,
            item[1]["latest_created_at"] if item[1]["latest_submitted_at"] is None else item[1]["submitted_at"],
        ))
        assessed = review["latest_submitted_at"] is not None
        estimate = (doc["review_estimates"] or {}).get(str(finding["id"])) if assessed else None
        summaries[doc["id"]] = {
            "status": "assessed" if assessed else "pending",
            "finding_id": finding["id"],
            "title": finding["title"],
            "responsible": review["responsible"] if assessed else review["latest_responsible"],
            "amount": review["amount"] if assessed else None,
            "effect": {"net": estimate["net"], "payback": estimate.get("payback")} if estimate else None,
        }
    return summaries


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
            revision = estimates[finding_id].get("clarification_revision")
            estimates[finding_id] = calculate(assumptions, answer.amount)
            if revision:
                estimates[finding_id]["clarification_revision"] = revision
            db.execute("UPDATE documents SET estimate = %s WHERE id = %s", (Jsonb(estimates), current["id"]))
            break
    return public_review(row), row["handoff_id"] if row["inbox_id"] else None
