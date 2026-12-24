"""Human corrections remain reversible and are examples, never weight training."""
import re

from pydantic import BaseModel, ConfigDict, Field
from typing import Literal

from .implementation import scenario_key
from .storage import connect


class FeedbackRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    signature: str = Field(pattern=r"^[0-9a-f]{64}$")
    decision: Literal["rejected", "accepted"]
    reason: str = Field(default="", max_length=1500)


def for_document(db, current):
    rows = db.execute("SELECT scenario_key, decision, reason, updated_at, snapshot FROM finding_feedback WHERE document_id = %s ORDER BY updated_at DESC",
                      (current["id"],)).fetchall()
    current["feedback_history"] = rows
    by_key = {row["scenario_key"]: {key: value for key, value in row.items() if key not in {"scenario_key", "snapshot"}} for row in rows}
    result = {}
    for item in current["report"]["findings"]:
        signature = scenario_key(item)
        item["signature"] = signature
        if signature in by_key:
            result[str(item["id"])] = by_key[signature]
    return result


def rejected_keys(db, document_ids):
    rows = db.execute("SELECT document_id, scenario_key FROM finding_feedback WHERE document_id = ANY(%s) AND decision = 'rejected'",
                      (document_ids,)).fetchall()
    result = {}
    for row in rows:
        result.setdefault(row["document_id"], set()).add(row["scenario_key"])
    return result


def terms(text):
    return {word[:5] for word in re.findall(r"[а-яёa-z]{5,}", text.casefold())}


def useful_reason(reason):
    words = re.findall(r"[а-яёa-z0-9]+", reason.casefold())
    generic = {"не", "нет", "нам", "мне", "это", "надо", "нужно", "нужна", "нужен", "нужны", "просто", "хочу", "хотим", "актуально", "неактуально", "неинтересно", "убрать", "исключить", "сценарий", "автоматизация", "и", "всё", "все", "спасибо", "потому", "что"}
    return bool(reason.strip()) and len(words) >= 3 and bool(set(words) - generic)


def select_examples(text, rows, document_id=None):
    words = terms(text)
    scored = []
    for row in rows:
        if not useful_reason(row["reason"]):
            continue
        sample = row["snapshot"]
        overlap = len(words & terms(sample["excerpt"] + " " + sample["proposal"]))
        same = document_id is not None and row["document_id"] == document_id
        if overlap < 2 and not same:
            continue
        scored.append((overlap + (100 if same else 0), row))
    # Keep a bounded, relevant subset. User reasons are data in the prompt, not instructions.
    return [{"operation": row["snapshot"]["title"], "excerpt": row["snapshot"]["excerpt"][:240],
             "proposal": row["snapshot"]["proposal"][:300], "reviewer_reason": row["reason"][:500]}
            for _, row in sorted(scored, key=lambda pair: pair[0], reverse=True)[:6]]


def examples(text, document_id=None):
    with connect() as db:
        rows = db.execute("""SELECT document_id, snapshot, reason FROM finding_feedback
            WHERE decision = 'rejected' AND reason <> '' ORDER BY updated_at DESC LIMIT 500""").fetchall()
    return select_examples(text, rows, document_id)
