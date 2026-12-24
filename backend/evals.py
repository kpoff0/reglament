"""Reproducible model comparisons on labelled, isolated procedures."""
from decimal import Decimal
import logging
import os
from time import monotonic
from typing import Literal
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, BackgroundTasks, HTTPException, Response
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from . import llm, specifications
from .analysis import analyze
from .eval_cases import CASES, VERSION
from .storage import connect

router = APIRouter(prefix="/api/evals", tags=["AI Evals"])
logger = logging.getLogger(__name__)
ACTIVE = ("queued", "running", "stopping")
SUITES = {"smoke": [CASES[i] for i in (0, 3, 10, 24, 27)], "full": CASES}
BRIEF_CRITERIA = {
    "scope": "ТЗ описывает нужную автоматизацию и учитывает ограничения регламента",
    "data": "Входные данные, результат и интеграции определены проверяемо",
    "exceptions": "Есть обработка исключений и конкретные критерии приёмки",
    "evidence": "Нет выдуманных API, подтверждённых чисел или фактов",
}
LOCK = 27361041


class StopRequested(Exception):
    pass


class RunRequest(BaseModel):
    models: list[llm.Choice] = Field(min_length=1, max_length=4)
    suite: Literal["smoke", "full"] = "full"
    specifications: bool = True
    budget_usd: Decimal = Field(gt=0, le=100, decimal_places=4)
    document_budget_usd: Decimal = Field(gt=0, le=100, decimal_places=4)


class ResumeRequest(BaseModel):
    budget_usd: Decimal = Field(gt=0, le=100, decimal_places=4)


class ReviewRequest(BaseModel):
    finding_index: int | None = Field(default=None, ge=0)
    brief_checks: list[str] | None = Field(default=None, max_length=len(BRIEF_CRITERIA))


def recover():
    # The advisory lock is held by an active worker and released on process exit.
    with connect() as db:
        result = db.execute("SELECT pg_try_advisory_xact_lock(%s) AS locked", (LOCK,)).fetchone()
        if result["locked"]:
            db.execute("""UPDATE ai_eval_runs SET status='paused', message=%s
                          WHERE status = ANY(%s)""", ("Прогон прерван перезапуском. Его можно продолжить.", list(ACTIVE)))


def match_evidence(case, findings):
    if not case.kind:
        return None
    start = case.text.index(case.excerpt)
    end = start + len(case.excerpt)
    matches = []
    for index, item in enumerate(findings):
        left = item["source_offset"]
        size = len(item["excerpt"])
        overlap = min(end, left + size) - max(start, left)
        if item["kind"] == case.kind and overlap >= min(24, size) and overlap * 2 >= size:
            matches.append((overlap, -index))
    return -max(matches)[1] if matches else None


def case_brief(case, config):
    finding = {"id": 1, "kind": case.kind, "title": case.name, "excerpt": case.excerpt,
               "proposal": case.improvement, "source_offset": case.text.index(case.excerpt)}
    context = specifications.snapshot({"id": 0, "name": case.name, "report": {"mode": "llm"}}, finding, case.text)
    return specifications.generate(context, specifications.GenerateRequest(signature="0" * 64), config, None)


def evaluate(case, model, include_brief, document_budget, *, previous=None, recorded=None):
    recorded_calls = recorded or []
    spent, unknown = ledger_totals(recorded_calls, [])
    case_meter = llm.UsageMeter(limit=document_budget, spent=spent, unknown=unknown)
    if previous is None:
        analysis_spent, analysis_unknown = ledger_totals([entry for entry in recorded_calls if entry["task"] == "analysis"], [])
        analysis_meter = llm.UsageMeter(spent=analysis_spent, unknown=analysis_unknown)
        start = monotonic()
        with llm.track_usage(case_meter), llm.track_usage(analysis_meter):
            report = analyze(case.text, use_model=True, model_config=model)
        findings = report["findings"]
        result = {
            "name": case.name, "status": report["mode"], "expected": case.kind is not None,
            "reference": case.excerpt if case.kind else None, "expected_improvement": case.improvement,
            "constraint": case.constraint, "findings": findings, "rejected_quotes": report["rejected_findings"],
            "matched_index": match_evidence(case, findings), "duration_ms": round((monotonic() - start) * 1000),
            "analysis_cost": str(analysis_meter.spent), "analysis_unknown_cost": analysis_meter.unknown,
        }
    else:
        result = dict(previous)
    brief, brief_status, pause_reason = None, "not_requested", ""
    if include_brief and case.kind and result["status"] != "failed":
        try:
            with llm.track_usage(case_meter):
                brief = case_brief(case, model)["markdown"]
            brief_status = "passed"
        except llm.BudgetError as error:
            brief_status = "budget_skipped" if case_meter.blocked else "pending"
            if brief_status == "pending":
                pause_reason = str(error)
        except StopRequested as error:
            brief_status, pause_reason = "pending", str(error)
        except specifications.QualityError:
            brief_status = "rejected"
        except llm.LLMError:
            brief_status = "failed"
    return {**result, "total_cost": str(case_meter.spent), "unknown_cost": case_meter.unknown,
            "brief": brief, "brief_status": brief_status, "pause_reason": pause_reason,
            "document_limit_reached": case_meter.blocked, "usage_tracked": recorded is not None}


def ledger_totals(entries, cases):
    legacy = [row["result"] for row in cases if not row["result"].get("usage_tracked")]
    spent = sum((entry["spent"] for entry in entries), Decimal(0)) + sum(Decimal(item["total_cost"]) for item in legacy)
    unknown = sum(entry["unknown"] for entry in entries) + sum(item["unknown_cost"] for item in legacy)
    return spent, unknown


def by_model(models, rows, entries=()):
    summary = []
    for index, model in enumerate(models):
        attempts = [row for row in rows if row["model_index"] == index]
        results = [row for row in attempts if row["result"]["status"] != "failed"]
        tp = fp = fn = judged = earned = 0
        for row in results:
            item, review = row["result"], row["review"]
            match = review["finding_index"] if review else item["matched_index"]
            hit = int(match is not None)
            tp += hit
            fp += len(item["findings"]) - hit + item["rejected_quotes"]
            fn += int(item["expected"]) - hit
            if review and review["brief_checks"] is not None:
                judged += 1
                earned += len(review["brief_checks"])
        costs = [row["result"] for row in attempts]
        brief_attempts = [row["result"]["brief_status"] for row in results if row["result"]["brief_status"] in {"passed", "rejected", "failed"}]
        spent, unknown = ledger_totals([entry for entry in entries if entry["model_index"] == index], attempts)
        summary.append({**model, "tested": len(attempts), "completed": len(results),
                        "partial": sum(row["result"]["status"] == "partial" for row in results),
                        "reviewed": sum(row["review"] is not None for row in results),
                        "tp": tp, "fp": fp, "fn": fn,
                        "precision": tp / (tp + fp) if tp + fp else None,
                        "recall": tp / (tp + fn) if tp + fn else None,
                        "f1": 2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else None,
                        "ms_per_doc": sum(item["duration_ms"] for item in costs) / len(costs) if costs else None,
                        "usd_per_doc": str(sum(Decimal(item["analysis_cost"]) for item in costs) / len(costs))
                            if costs and not any(item["analysis_unknown_cost"] for item in costs) else None,
                        "total_usd": str(spent), "unknown_cost": unknown,
                        "passed_briefs": brief_attempts.count("passed"), "brief_attempts": len(brief_attempts),
                        "graded_briefs": judged, "brief_score": earned / (judged * len(BRIEF_CRITERIA)) if judged else None})
    return summary


def get_run(db, run_id):
    row = db.execute("SELECT * FROM ai_eval_runs WHERE id=%s", (run_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Прогон не найден.")
    return row


def results_for(db, run_id):
    return db.execute("""SELECT model_index, case_id, result, review FROM ai_eval_results
                         WHERE run_id=%s ORDER BY model_index, case_id""", (run_id,)).fetchall()


def usage_for(db, run_id):
    return db.execute("""SELECT eval_model_index AS model_index, eval_case_id AS case_id, task,
                         coalesce(sum(cost), 0) AS spent, count(*) FILTER (WHERE cost IS NULL) AS unknown
                         FROM llm_usage WHERE eval_run_id=%s GROUP BY eval_model_index, eval_case_id, task""", (run_id,)).fetchall()


def validate_models(models):
    accounts = {item["id"]: item for item in llm.accounts()}
    catalogs = {}
    seen = set()
    for model in models:
        key = (model.account_id, model.model)
        if key in seen:
            raise llm.LLMError("Добавьте каждую модель один раз.")
        seen.add(key)
        if model.account_id == "local":
            if os.getenv("OLLAMA_URL") and os.getenv("OLLAMA_MODEL") == model.model:
                continue
            raise llm.LLMError("Локальная модель не настроена.")
        if model.account_id not in accounts:
            raise llm.LLMError("Подключение не найдено.")
        if model.account_id not in catalogs:
            catalogs[model.account_id] = {item["id"] for item in llm.fetch_models(accounts[model.account_id])}
        if model.model not in catalogs[model.account_id]:
            raise llm.LLMError("Модель недоступна на выбранном подключении.")


def end_run(run_id, status, message=""):
    with connect() as db:
        db.execute("UPDATE ai_eval_runs SET status=%s, message=%s WHERE id=%s", (status, message, run_id))


def ensure_running(run_id):
    with connect() as db:
        if get_run(db, run_id)["status"] != "running":
            raise StopRequested("Прогон остановлен. Готовые результаты сохранены.")


def work(run_id):
    # Hold a session lock across case commits, without holding a transaction open during LLM calls.
    with connect(dedicated=True) as guard:
        locked = guard.execute("SELECT pg_try_advisory_lock(%s) AS locked", (LOCK,)).fetchone()["locked"]
        guard.commit()
        if not locked:
            end_run(run_id, "paused", "Выполняется другой прогон. Продолжите после его завершения.")
            return
        try:
            run_cases(run_id)
        except StopRequested as error:
            end_run(run_id, "paused", str(error))
        except Exception:
            logger.exception("AI evaluation job failed")
            end_run(run_id, "paused", "Ошибка выполнения. Сохранённые результаты доступны, прогон можно продолжить.")
        finally:
            guard.execute("SELECT pg_advisory_unlock(%s)", (LOCK,))


def run_cases(run_id):
    with connect() as db:
        run = db.execute("UPDATE ai_eval_runs SET status='running' WHERE id=%s AND status='queued' RETURNING *", (run_id,)).fetchone()
        if not run:
            return
        rows = results_for(db, run_id)
        entries = usage_for(db, run_id)
    config = run["config"]
    previous_results = {(row["case_id"], row["model_index"]): row["result"] for row in rows}
    spent, unknown = ledger_totals(entries, rows)
    meter = llm.UsageMeter(limit=Decimal(config["budget_usd"]), spent=spent, unknown=unknown)
    with llm.track_usage(meter):
        for case in SUITES[config["suite"]]:
            for index, model in enumerate(config["models"]):
                previous = previous_results.get((case.id, index))
                if previous is not None and previous["brief_status"] != "pending":
                    continue
                ensure_running(run_id)
                try:
                    meter.check()
                except llm.LLMError as error:
                    end_run(run_id, "paused", str(error))
                    return
                recorded = [item for item in entries if (item["case_id"], item["model_index"]) == (case.id, index)]
                with llm.track_eval_calls(run_id, index, case.id, before_call=lambda: ensure_running(run_id)):
                    result = evaluate(case, model, config["specifications"], Decimal(config["document_budget_usd"]),
                                      previous=previous, recorded=recorded)
                with connect() as db:
                    db.execute("""INSERT INTO ai_eval_results (run_id, model_index, case_id, result) VALUES (%s,%s,%s,%s)
                                  ON CONFLICT (run_id, model_index, case_id) DO UPDATE SET result=EXCLUDED.result""",
                               (run_id, index, case.id, Jsonb(result)))
                if result["brief_status"] == "pending":
                    end_run(run_id, "paused", result["pause_reason"])
                    return
    end_run(run_id, "complete")


@router.get("")
def list_runs(response: Response):
    response.headers["Cache-Control"] = "no-store"
    with connect() as db:
        runs = db.execute("""SELECT id, created_at, dataset, status, config->>'suite' AS suite FROM ai_eval_runs
                             ORDER BY created_at DESC LIMIT 30""").fetchall()
    return {"dataset": VERSION, "suites": {key: len(cases) for key, cases in SUITES.items()}, "runs": runs}


@router.post("", status_code=202)
def start(request: RunRequest, background: BackgroundTasks):
    try:
        validate_models(request.models)
    except (llm.LLMError, httpx.HTTPError, KeyError, TypeError) as error:
        raise HTTPException(422, str(error) if isinstance(error, llm.LLMError) else "Каталог моделей недоступен.") from None
    run_id = uuid4()
    try:
        with connect() as db:
            db.execute("INSERT INTO ai_eval_runs (id, dataset, config, status) VALUES (%s,%s,%s,'queued')",
                       (run_id, VERSION, Jsonb(request.model_dump(mode="json"))))
    except UniqueViolation:
        raise HTTPException(409, "Сначала завершите или остановите текущий прогон.") from None
    background.add_task(work, run_id)
    return {"id": run_id}


@router.get("/{run_id}")
def details(run_id: UUID, response: Response):
    response.headers["Cache-Control"] = "no-store"
    with connect() as db:
        run = get_run(db, run_id)
        rows = results_for(db, run_id)
        entries = usage_for(db, run_id)
    models = run["config"]["models"]
    cases = [{"model_index": row["model_index"], "case_id": row["case_id"], "name": row["result"]["name"],
              "status": row["result"]["status"], "brief_status": row["result"]["brief_status"],
              "reviewed": row["review"] is not None} for row in rows]
    return {**run, "results": cases, "finished": sum(item["brief_status"] != "pending" for item in cases),
            "summary": by_model(models, rows, entries), "criteria": BRIEF_CRITERIA,
            "total": len(models) * len(SUITES[run["config"]["suite"]]) if run["dataset"] == VERSION else None}


@router.post("/{run_id}/stop")
def stop(run_id: UUID):
    with connect() as db:
        get_run(db, run_id)
        db.execute("""UPDATE ai_eval_runs SET status=CASE WHEN status='queued' THEN 'paused' ELSE 'stopping' END
                      WHERE id=%s AND status IN ('queued','running')""", (run_id,))
    return {"id": run_id}


@router.post("/{run_id}/resume", status_code=202)
def resume(run_id: UUID, request: ResumeRequest, background: BackgroundTasks):
    try:
        with connect() as db:
            run = get_run(db, run_id)
            if run["dataset"] != VERSION:
                raise HTTPException(409, "Версия набора изменилась. Создайте новый прогон.")
            if run["status"] != "paused":
                raise HTTPException(409, "Продолжить можно только приостановленный прогон.")
            rows = results_for(db, run_id)
            spent, unknown = ledger_totals(usage_for(db, run_id), rows)
            if unknown:
                raise HTTPException(409, "Провайдер не сообщил часть расходов. Проверьте списания и запустите новый прогон.")
            if request.budget_usd <= spent:
                raise HTTPException(422, "Предел должен превышать уже учтённые расходы прогона.")
            updated = db.execute("""UPDATE ai_eval_runs SET status='queued', message='', config=%s
                                    WHERE id=%s AND status='paused' RETURNING id""",
                                 (Jsonb({**run["config"], "budget_usd": str(request.budget_usd)}), run_id)).fetchone()
            if not updated:
                raise HTTPException(409, "Прогон уже изменился.")
    except UniqueViolation:
        raise HTTPException(409, "Сначала завершите другой прогон.") from None
    background.add_task(work, run_id)
    return {"id": run_id}


@router.get("/{run_id}/results/{model_index}/{case_id}")
def get_result(run_id: UUID, model_index: int, case_id: str, response: Response):
    response.headers["Cache-Control"] = "no-store"
    with connect() as db:
        row = db.execute("""SELECT result, review FROM ai_eval_results WHERE run_id=%s AND model_index=%s AND case_id=%s""",
                         (run_id, model_index, case_id)).fetchone()
    if not row:
        raise HTTPException(404, "Результат не найден.")
    return row


@router.put("/{run_id}/results/{model_index}/{case_id}")
def review_result(run_id: UUID, model_index: int, case_id: str, review: ReviewRequest):
    with connect() as db:
        row = db.execute("""SELECT result FROM ai_eval_results WHERE run_id=%s AND model_index=%s AND case_id=%s FOR UPDATE""",
                         (run_id, model_index, case_id)).fetchone()
        if not row:
            raise HTTPException(404, "Результат не найден.")
        item = row["result"]
        if item["status"] == "failed" or (review.finding_index is not None and
                 (not item["expected"] or review.finding_index >= len(item["findings"]))):
            raise HTTPException(422, "Выберите рекомендацию, соответствующую разметке этого документа.")
        if review.brief_checks is not None and (not item["brief"] or len(set(review.brief_checks)) != len(review.brief_checks)
                                              or set(review.brief_checks) - BRIEF_CRITERIA.keys()):
            raise HTTPException(422, "Выберите критерии для сгенерированного ТЗ.")
        db.execute("UPDATE ai_eval_results SET review=%s WHERE run_id=%s AND model_index=%s AND case_id=%s",
                   (Jsonb(review.model_dump()), run_id, model_index, case_id))
    return {"review": review}
