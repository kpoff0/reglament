from contextlib import asynccontextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
from typing import Annotated
import zipfile
from uuid import UUID, uuid4

from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI, File, Header, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from psycopg.types.json import Jsonb
import httpx
import rarfile

from . import handoff, implementation, review_notifications, llm, llm_monitoring, feedback, clarifications, vision, specifications, effects, priorities, evals, process_graph, portfolio, analysis_jobs
from .analysis import analyze
from .process_diagrams import infer_actor
from .economics import Estimate, calculate
from .extract import MAX_FILES, MAX_EXPANDED, ImportError, archive_entries, extract_text, extension, checked_read
from .sources import SourceError, SourceRequest, limit_for, read_source
from .storage import connect, database_session, initialize

ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / ".env")
DIST = ROOT / "frontend" / "dist"


@asynccontextmanager
async def lifespan(app):
    with database_session():
        initialize()
        evals.recover()
        analysis_jobs.recover()
        yield


app = FastAPI(title="Reglatrix", lifespan=lifespan)
app.include_router(review_notifications.router)
app.include_router(llm.router)
app.include_router(llm_monitoring.router)
app.include_router(priorities.router)
app.include_router(evals.router)
app.include_router(portfolio.router)


@app.middleware("http")
async def protect_imports(request: Request, call_next):
    if request.url.path.startswith("/api/") and request.method in {"POST", "PUT", "DELETE"}:
        if request.headers.get("x-reglament") != "1":
            return JSONResponse({"detail": "Запрос требует заголовок X-Reglament: 1."}, 403)
        if request.url.path == "/api/import":
            try:
                size = int(request.headers["content-length"])
            except (KeyError, ValueError):
                return JSONResponse({"detail": "Укажите размер запроса Content-Length."}, 411)
            if size > 105 * 1024 * 1024 or request.headers.get("transfer-encoding"):
                return JSONResponse({"detail": "Общий размер загрузки превышает 105 МБ."}, 413)
    return await call_next(request)


def new_results():
    return {"imported": [], "duplicates": [], "errors": [], "processed": 0, "expanded": 0}


def public_results(results):
    return {key: results[key] for key in ("imported", "duplicates", "errors")}


def error_item(results, name, message):
    results["errors"].append({"name": name, "message": message})


def store_document(name, source, data, results):
    if results["processed"] >= MAX_FILES or results["expanded"] + len(data) > MAX_EXPANDED:
        raise ImportError("Лимит одной операции — 100 документов и 100 МБ распакованных данных.")
    results["processed"] += 1
    results["expanded"] += len(data)
    fingerprint = sha256(data).hexdigest()
    with connect() as db:
        existing = db.execute("SELECT id, name, visuals FROM documents WHERE fingerprint = %s", (fingerprint,)).fetchone()
        if existing:
            if not existing["visuals"] and extension(name) in {".docx", ".pdf"}:
                _, restored_visuals = vision.extract_document(name, data)
                if restored_visuals:
                    db.execute("""UPDATE documents SET visuals = %s, report = jsonb_set(jsonb_set(report,
                        '{mode}', '"partial"'::jsonb), '{note}', %s) WHERE id = %s""",
                        (Jsonb(restored_visuals), Jsonb("Иллюстрации добавлены повторной загрузкой. Запустите проверку моделью."), existing["id"]))
                    results["imported"].append({"id": existing["id"], "name": existing["name"]})
                    return
            existing.pop("visuals")
            results["duplicates"].append(existing)
            return
    content, visuals = vision.extract_document(name, data)
    config = llm.selection("analysis")
    pending = analyze(content, visuals=visuals)
    with connect() as db:
        row = db.execute("""
            INSERT INTO documents (fingerprint, name, source, content, report, visuals)
            VALUES (%s, %s, %s, %s, %s, %s)
            ON CONFLICT (fingerprint) DO NOTHING
            RETURNING id, name
        """, (fingerprint, name, source, content, Jsonb(pending), Jsonb(visuals))).fetchone()
        if not row:
            existing = db.execute("SELECT id, name FROM documents WHERE fingerprint = %s", (fingerprint,)).fetchone()
            results["duplicates"].append(existing)
            return
    if config:
        report = analyze(content, use_model=True, model_config=config, document_id=row["id"],
                         feedback_examples=feedback.examples(content, row["id"]), visuals=visuals, vision_config=llm.selection("vision"))
        implementation.reconcile_scenarios([], report["findings"])
        with connect() as db:
            db.execute("UPDATE documents SET report = %s WHERE id = %s AND report = %s",
                       (Jsonb(report), row["id"], Jsonb(pending)))
    results["imported"].append(row)


def ingest(name, data, source, results):
    invalid = (zipfile.BadZipFile, rarfile.Error, RuntimeError, ValueError, OSError, KeyError)
    try:
        if extension(name) in {".zip", ".rar"}:
            for inner, contents, error in archive_entries(name, data):
                label = f"{name} → {inner}"
                if error:
                    error_item(results, label, error)
                    continue
                try:
                    store_document(label, source, contents, results)
                except ImportError as failure:
                    error_item(results, label, str(failure))
                    if results["processed"] >= MAX_FILES:
                        break
                except invalid:
                    error_item(results, label, "Не удалось прочитать документ. Проверьте его формат и целостность.")
        else:
            store_document(name, source, data, results)
    except ImportError as failure:
        error_item(results, name, str(failure))
    except invalid:
        error_item(results, name, "Не удалось прочитать файл. Проверьте его формат и целостность.")


@app.get("/api/status")
def status():
    with connect() as db:
        db.execute("SELECT 1")
    return {"database": "postgresql", "model": bool(llm.selection("analysis")),
            "diagram_model": bool(llm.selection("diagrams"))}


@app.get("/api/documents")
def documents():
    with connect() as db:
        db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        rows = db.execute("""
            SELECT id, name, source, department, created_at, report->>'mode' AS mode,
                   jsonb_array_length(report->'findings') AS findings,
                   (SELECT count(*) FROM jsonb_array_elements(report->'findings') AS item
                     WHERE item->>'kind' = 'bottleneck') AS bottlenecks,
                   CASE WHEN estimate IS NULL OR estimate = '{}'::jsonb THEN false ELSE true END AS estimated,
                   report->'findings' AS review_findings, estimate AS review_estimates
            FROM documents ORDER BY id DESC
        """).fetchall()
        excluded = feedback.rejected_keys(db, [row["id"] for row in rows])
        revisions = {(item["document_id"], item["scenario_key"]): str(item["revision"]) for item in db.execute(
            "SELECT document_id, scenario_key, revision FROM scenario_clarifications WHERE document_id = ANY(%s)",
            ([row["id"] for row in rows],)).fetchall()}
        for row in rows:
            row["review_findings"] = [item for item in row["review_findings"]
                                      if implementation.scenario_key(item) not in excluded.get(row["id"], set())]
            row["findings"] = len(row["review_findings"])
            row["bottlenecks"] = sum(item["kind"] == "bottleneck" for item in row["review_findings"])
            row["review_estimates"] = dict(row["review_estimates"] or {})
            for item in row["review_findings"]:
                saved = row["review_estimates"].get(str(item["id"]), {})
                revision = revisions.get((row["id"], implementation.scenario_key(item)))
                if (revision or saved.get("clarification_revision")) and str(saved.get("clarification_revision")) != revision:
                    row["review_estimates"].pop(str(item["id"]), None)
            row["estimated"] = any(str(item["id"]) in (row["review_estimates"] or {}) for item in row["review_findings"])
        summaries = implementation.board_reviews(db, rows)
    for row in rows:
        del row["review_findings"], row["review_estimates"]
        row["board_review"] = summaries.get(row["id"])
    return rows


def document(db, document_id, lock=False, *, project_diagrams=True):
    query = "SELECT id, name, source, created_at, report, estimate, visuals FROM documents WHERE id = %s"
    row = db.execute(query + (" FOR UPDATE" if lock else ""), (document_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Документ не найден.")
    row["estimate"] = row["estimate"] or {}
    row["visuals"] = [{key: value for key, value in item.items() if key != "data_url"} for item in row["visuals"]]
    row["finding_feedback"] = feedback.for_document(db, row)
    clarification_rows = db.execute("""SELECT scenario_key, revision, answers, context, proposal, updated_at
                                       FROM scenario_clarifications WHERE document_id = %s""", (document_id,)).fetchall()
    by_key = {item["scenario_key"]: {key: value for key, value in item.items() if key != "scenario_key"} for item in clarification_rows}
    row["clarifications"] = {str(item["id"]): by_key[item["signature"]] for item in row["report"]["findings"] if item["signature"] in by_key}
    for finding_id, saved in row["estimate"].items():
        revision = row["clarifications"].get(finding_id, {}).get("revision")
        saved["clarification_outdated"] = bool(revision or saved.get("clarification_revision")) and str(saved.get("clarification_revision")) != str(revision)
    draft = row["report"].get("process_diagrams", {})
    for node in draft.get("nodes", []):
        # Older saved drafts gain lanes without another paid model call.
        node["actor"] = infer_actor(node["excerpt"], node.get("actor", ""))
    if project_diagrams and draft.get("flows"):
        excluded = {int(key) for key, item in row["finding_feedback"].items() if item["decision"] == "rejected"}
        current_flow = process_graph.project_as_is(draft)
        if current_flow is not None:
            draft["flows"]["as-is"] = current_flow
        proposed_flow = process_graph.project_to_be(draft, row["report"]["findings"], excluded)
        if proposed_flow is not None:
            draft["flows"]["to-be"] = proposed_flow
    row["implementation_reviews"] = implementation.reviews_for_document(db, row)
    return row


@app.get("/api/documents/{document_id}")
def get_document(document_id: int):
    with connect() as db:
        return document(db, document_id)


@app.get("/api/documents/{document_id}/visuals/{visual_id}")
def get_visual(document_id: int, visual_id: str):
    import base64
    with connect() as db:
        row = db.execute("SELECT visuals FROM documents WHERE id = %s", (document_id,)).fetchone()
    visual = next((item for item in (row or {}).get("visuals", []) if item["id"] == visual_id), None)
    if not visual or not visual.get("data_url"):
        raise HTTPException(404, "Изображение недоступно.")
    return Response(base64.b64decode(visual["data_url"].split(",", 1)[1]), media_type="image/jpeg",
                    headers={"Cache-Control": "private, no-store"})


@app.post("/api/documents/{document_id}/process-diagrams")
@llm.operation_budget
def process_diagrams(document_id: int, replace_edited: bool = False):
    with connect() as db:
        row = db.execute("SELECT content, report FROM documents WHERE id = %s", (document_id,)).fetchone()
        excluded = feedback.rejected_keys(db, [document_id]).get(document_id, set())
    if not row:
        raise HTTPException(404, "Документ не найден.")
    if row["report"].get("process_diagrams", {}).get("edited_variants") and not replace_edited:
        raise HTTPException(409, "Подтвердите замену схем, в которых сохранены ручные правки.")
    config = llm.selection("diagrams")
    diagram_text, visual_ranges = vision.augmented_text(row["content"], row["report"].get("visual_reviews", []))
    findings = [item for item in row["report"]["findings"] if implementation.scenario_key(item) not in excluded]
    draft = process_graph.build_process(diagram_text, findings, config, document_id)
    draft["revision"] = str(uuid4())
    for node in draft["nodes"]:
        for left, right, visual_id, label in visual_ranges:
            if left <= node["source_offset"] < right:
                node.update(source_kind="image", visual_id=visual_id, visual_label=label)
                break
    with connect() as db:
        current = document(db, document_id, lock=True)
        analysis_before = [{key: value for key, value in item.items() if key != "signature"} for item in row["report"]["findings"]]
        analysis_after = [{key: value for key, value in item.items() if key != "signature"} for item in current["report"]["findings"]]
        if (analysis_before != analysis_after or excluded != feedback.rejected_keys(db, [document_id]).get(document_id, set())
                or current["report"].get("process_diagrams", {}).get("revision") != row["report"].get("process_diagrams", {}).get("revision")):
            raise HTTPException(409, "Анализ документа изменился. Обновите отчёт и постройте схемы заново.")
        # Patch only this key so saved calculations and concurrent report data survive.
        db.execute("UPDATE documents SET report = jsonb_set(report, '{process_diagrams}', %s) WHERE id = %s",
                   (Jsonb(draft), document_id))
        return document(db, document_id)


def flow_variant(variant):
    if variant not in {"as-is", "to-be"}:
        raise HTTPException(404, "Вариант схемы не найден.")


@app.put("/api/documents/{document_id}/process-diagrams/{variant}")
def save_process_flow(document_id: int, variant: str, edit: process_graph.ProcessEdit):
    flow_variant(variant)
    with connect() as db:
        current = document(db, document_id, lock=True, project_diagrams=False)
        draft = current["report"].get("process_diagrams")
        if not draft or draft.get("revision") != edit.revision:
            raise HTTPException(409, "Схема изменилась. Обновите отчёт перед редактированием.")
        try:
            process_graph.validate(edit.graph, {node["id"] for node in draft["nodes"]})
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        edited_flow = edit.graph.model_dump()
        if variant == "to-be":
            excluded = {int(key) for key, item in current["finding_feedback"].items() if item["decision"] == "rejected"}
            edited_flow = process_graph.preserve_hidden_proposals(draft, edited_flow, current["report"]["findings"], excluded)
        draft.setdefault("flows", {})[variant] = edited_flow
        draft["revision"] = str(uuid4())
        edited = set(draft.get("edited_variants", [])) | {variant}
        draft["edited_variants"] = sorted(edited)
        db.execute("UPDATE documents SET report = jsonb_set(report, '{process_diagrams}', %s) WHERE id = %s",
                   (Jsonb(draft), document_id))
        return document(db, document_id)


@app.get("/api/documents/{document_id}/process-diagrams/{variant}/bpmn")
def process_bpmn(document_id: int, variant: str):
    flow_variant(variant)
    with connect() as db:
        current = document(db, document_id)
    draft = current["report"].get("process_diagrams")
    if draft is None:
        raise HTTPException(404, "Сначала постройте схему.")
    flow = draft.get("flows", {}).get(variant)
    if not flow:
        findings = [item for item in current["report"]["findings"]
                    if current["finding_feedback"].get(str(item["id"]), {}).get("decision") != "rejected"]
        flow = process_graph.suggested_flow(draft, findings, variant)
    try:
        graph = process_graph.Graph.model_validate(flow)
        process_graph.validate(graph, {node["id"] for node in draft["nodes"]})
    except ValueError as error:
        raise HTTPException(422, f"Исправьте схему перед экспортом. {error}") from None
    return Response(process_graph.export_bpmn(graph, f"{current['name']} · {variant.upper()}"), media_type="application/xml",
                    headers={"Content-Disposition": f'attachment; filename="reglament-{document_id}-{variant}.bpmn"',
                             "Cache-Control": "no-store"})


def scenario(current, finding_id, allow_rejected=False):
    match = next((item for item in current["report"]["findings"] if item["id"] == finding_id), None)
    if match is None:
        raise HTTPException(404, "Сценарий не найден.")
    if not allow_rejected and current.get("finding_feedback", {}).get(str(finding_id), {}).get("decision") == "rejected":
        raise HTTPException(409, "Сценарий исключён. Сначала верните его в работу.")
    return match


@app.put("/api/documents/{document_id}/findings/{finding_id}/feedback")
def save_finding_feedback(document_id: int, finding_id: int, answer: feedback.FeedbackRequest):
    with connect() as db:
        current = document(db, document_id, lock=True)
        finding = scenario(current, finding_id, allow_rejected=True)
        signature = implementation.scenario_key(finding)
        if signature != answer.signature:
            raise HTTPException(409, "Сценарий изменился после анализа. Обновите отчёт и проверьте действие ещё раз.")
        db.execute("""INSERT INTO finding_feedback (document_id, scenario_key, decision, reason, snapshot)
            VALUES (%s, %s, %s, %s, %s) ON CONFLICT (document_id, scenario_key) DO UPDATE
            SET decision = EXCLUDED.decision, reason = EXCLUDED.reason, snapshot = EXCLUDED.snapshot, updated_at = now()""",
            (document_id, signature, answer.decision, answer.reason, Jsonb(finding)))
        old_decision = current["finding_feedback"].get(str(finding_id), {}).get("decision")
        draft = current["report"].get("process_diagrams", {})
        if (old_decision == "rejected") != (answer.decision == "rejected") and any(
            finding_id in node["finding_ids"] for node in draft.get("nodes", [])
        ):
            db.execute("""UPDATE documents SET report = jsonb_set(report, '{process_diagrams,revision}', %s) WHERE id = %s""",
                       (Jsonb(str(uuid4())), document_id))
        return document(db, document_id)


@app.put("/api/documents/{document_id}/feedback/{signature}/restore")
def restore_historical_feedback(document_id: int, signature: str):
    with connect() as db:
        document(db, document_id, lock=True)
        row = db.execute("""UPDATE finding_feedback SET decision = 'accepted', updated_at = now()
                            WHERE document_id = %s AND scenario_key = %s RETURNING scenario_key""",
                         (document_id, signature)).fetchone()
        if not row:
            raise HTTPException(404, "Отзыв не найден.")
        return document(db, document_id)


@app.get("/api/documents/{document_id}/findings/{finding_id}/handoff")
def handoff_form(document_id: int, finding_id: int):
    config = handoff.settings()
    contacts, contact_error = handoff.contacts()
    with connect() as db:
        current = document(db, document_id)
        finding = scenario(current, finding_id)
        preview = handoff.preview(current, finding)
        records = db.execute("""
            SELECT request_id, payload, delivery, created_at FROM automation_handoffs
            WHERE document_id = %s AND finding_id = %s
                AND payload->'request'->'preview'->>'title' = %s
            ORDER BY created_at DESC LIMIT 10
        """, (document_id, finding_id, preview["title"])).fetchall()
    return {"channels": list(config), "contacts": contacts, "contact_error": contact_error,
            "preview": preview, "history": [handoff.public_handoff(row) for row in records],
            "external_review_link": bool(implementation.external_review_origin())}


@app.post("/api/documents/{document_id}/findings/{finding_id}/handoff")
def handoff_submit(document_id: int, finding_id: int, request: handoff.HandoffRequest):
    config = handoff.settings()
    with connect() as db:
        previous = handoff.previously_saved(db, document_id, finding_id, request)
        if previous:
            return handoff.public_handoff(previous)
        current = document(db, document_id, lock=True)
        reserved = handoff.reserve(db, current, scenario(current, finding_id), request, config)
        if reserved is None:
            return handoff.public_handoff(handoff.previously_saved(db, document_id, finding_id, request))
    recipients, token = reserved
    handoff.dispatch(request, recipients, config, token)
    with connect() as db:
        return handoff.public_handoff(handoff.saved_handoff(db, request.request_id))


@app.get("/api/implementation-review")
def specialist_review(response: Response, x_implementation_token: str = Header(default="")):
    response.headers["Cache-Control"] = "no-store"
    with connect() as db:
        return implementation.public_review(implementation.review_row(db, x_implementation_token))


@app.post("/api/implementation-review")
def specialist_submit(answer: implementation.ReviewAnswer, response: Response, background: BackgroundTasks,
                      x_implementation_token: str = Header(default="")):
    response.headers["Cache-Control"] = "no-store"
    with connect() as db:
        review, notification = implementation.accept_review(db, x_implementation_token, answer)
    if notification:
        background.add_task(review_notifications.publish, notification)
    return review


@app.post("/api/import")
@llm.operation_budget
def import_files(files: Annotated[list[UploadFile], File()]):
    if len(files) > MAX_FILES:
        raise HTTPException(413, "За один раз можно загрузить до 100 файлов.")
    results = new_results()
    for file in files:
        name = (file.filename or "Документ").replace(chr(92), "/").rsplit("/", 1)[-1][:255]
        try:
            ingest(name, checked_read(file.file, limit_for(name)), "manual", results)
        except ImportError as error:
            error_item(results, name, str(error))
    return public_results(results)


@app.post("/api/import/demo")
@llm.operation_budget
def import_demo():
    results = new_results()
    ingest("Регламент ремонта оборудования.txt", (ROOT / "backend" / "demo.txt").read_bytes(), "demo", results)
    return public_results(results)


@app.post("/api/import/source")
@llm.operation_budget
def import_source(request: SourceRequest):
    results = new_results()
    try:
        read_source(request, ingest, results)
    except (SourceError, ImportError) as error:
        error_item(results, "Источник", str(error))
    except (httpx.HTTPError, ValueError, KeyError, TypeError, OSError):
        error_item(results, "Источник", "Не удалось прочитать папку. Проверьте адрес, учётные данные и права доступа.")
    return public_results(results)


@app.post("/api/documents/{document_id}/reanalyze")
@llm.operation_budget
def reanalyze(document_id: int):
    return run_reanalysis(document_id)


@app.get("/api/documents/{document_id}/analysis-job")
def get_analysis_job(document_id: int, response: Response):
    response.headers["Cache-Control"] = "no-store"
    return analysis_jobs.latest(document_id)


@app.post("/api/documents/{document_id}/analysis-job", status_code=202)
def start_analysis_job(document_id: int, background: BackgroundTasks):
    if not llm.selection("analysis"):
        raise HTTPException(409, "Выберите модель для анализа на вкладке «ИИ и расходы».")
    job = analysis_jobs.start(document_id)
    background.add_task(analysis_jobs.worker, job, run_reanalysis)
    return analysis_jobs.latest(document_id)


@app.post("/api/documents/{document_id}/analysis-job/{job_id}/stop")
def stop_analysis_job(document_id: int, job_id: UUID):
    analysis_jobs.stop(document_id, job_id)
    return analysis_jobs.latest(document_id)


@app.post("/api/documents/{document_id}/analysis-job/{job_id}/resume", status_code=202)
def resume_analysis_job(document_id: int, job_id: UUID, background: BackgroundTasks):
    analysis_jobs.resume(document_id, job_id)
    background.add_task(analysis_jobs.worker, job_id, run_reanalysis)
    return analysis_jobs.latest(document_id)


def run_reanalysis(document_id, checkpoint=None):
    config = llm.selection("analysis")
    if not config:
        raise HTTPException(409, "Выберите модель для анализа на вкладке «ИИ и расходы».")
    with connect() as db:
        row = db.execute("SELECT content, visuals FROM documents WHERE id = %s", (document_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Документ не найден.")
    examples = feedback.examples(row["content"], document_id)
    vision_config = llm.selection("vision")
    if checkpoint:
        inputs = [row["content"], row["visuals"], config, vision_config, examples, "analysis-v2"]
        checkpoint.bind(sha256(json.dumps(inputs, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest())
    report = analyze(row["content"], use_model=True, model_config=config, document_id=document_id,
                     feedback_examples=examples, visuals=row["visuals"], vision_config=vision_config,
                     checkpoint=checkpoint)
    if checkpoint and report["chunks_completed"] < report["chunks_total"]:
        raise analysis_jobs.Paused(report["note"] or "Проверка прервана. Можно продолжить с сохранённых фрагментов.")
    if report["mode"] not in {"llm", "partial"}:
        raise HTTPException(502, (report["note"].strip() or "LLM не завершила анализ.") + " Предыдущий отчёт и расчёты сохранены.")
    with connect() as db:
        if checkpoint:
            checkpoint.check(db)
        previous = document(db, document_id, lock=True, project_diagrams=False)
        if report["mode"] == "partial" and (
            previous["report"]["mode"] == "llm" or previous["report"]["findings"] or previous["estimate"]
        ):
            reason = report["note"].strip() or "Модель вернула неполный результат."
            notice = reason + " Предыдущий отчёт и расчёты сохранены."
            if checkpoint:
                checkpoint.complete(db, notice)
            return {**previous, "reanalyze_notice": notice}
        retained = implementation.reconcile_report(db, document_id, previous, report)
        old_ids = {implementation.scenario_key(f): str(f["id"]) for f in previous["report"]["findings"]}
        old_draft = previous["report"].get("process_diagrams")
        if old_draft and old_draft.get("edited_variants"):
            new_ids = {old_ids[implementation.scenario_key(item)]: item["id"] for item in report["findings"]
                       if implementation.scenario_key(item) in old_ids}
            for node in old_draft["nodes"]:
                node["finding_ids"] = [new_ids[str(item)] for item in node["finding_ids"] if str(item) in new_ids]
            mapped = {item for node in old_draft["nodes"] for item in node["finding_ids"]}
            old_draft["unmapped_finding_ids"] = [item["id"] for item in report["findings"] if item["id"] not in mapped]
            old_draft["revision"] = str(uuid4())
            old_draft["note"] = "Ручные правки сохранены. Сверьте схему с обновлённым отчётом."
            report["process_diagrams"] = old_draft
        db.execute("UPDATE documents SET report = %s, estimate = %s WHERE id = %s",
                   (Jsonb(report), Jsonb(retained), document_id))
        if checkpoint:
            checkpoint.complete(db, "Проверка завершена.")
        return document(db, document_id)


@app.put("/api/documents/{document_id}/estimate/{finding_id}")
def estimate(document_id: int, finding_id: int, assumptions: clarifications.EstimateRequest):
    if assumptions.after > assumptions.before:
        raise HTTPException(422, "Время после автоматизации должно быть не больше исходного.")
    with connect() as db:
        current = document(db, document_id, lock=True)
        finding = scenario(current, finding_id)
        if assumptions.signature and assumptions.signature != implementation.scenario_key(finding):
            raise HTTPException(409, "Сценарий изменился. Обновите отчёт.")
        saved = clarifications.load(db, document_id, implementation.scenario_key(finding))
        if (saved or assumptions.clarification_revision) and (not saved or str(saved["revision"]) != str(assumptions.clarification_revision)):
            raise HTTPException(409, "Ответы изменились. Обновите исходные числа по актуальным ответам.")
        amount = current["implementation_reviews"].get(str(finding_id), {}).get("amount")
        result = calculate(assumptions, amount)
        if assumptions.clarification_revision:
            result["clarification_revision"] = str(assumptions.clarification_revision)
        current["estimate"][str(finding_id)] = result
        db.execute("UPDATE documents SET estimate = %s WHERE id = %s", (Jsonb(current["estimate"]), document_id))
    return result


def specification_context(db, current, finding):
    content = db.execute("SELECT content FROM documents WHERE id = %s", (current["id"],)).fetchone()["content"]
    return specifications.snapshot(current, finding, content)


def priority_context(db, document_id, signature):
    current = document(db, document_id, lock=True)
    finding = priorities.active_finding(db, document_id, signature, current['report']['findings'])
    saved = specifications.load(db, document_id, signature)
    snapshot = specification_context(db, current, finding)
    spec = specifications.public(saved, snapshot)
    brief = (spec.get('brief') or {}) if spec and not spec['outdated'] else {}
    answers = snapshot['answers'] or {}
    return {
        'scenario': {key: finding.get(key) for key in ('title', 'excerpt', 'proposal', 'limitations', 'questions')},
        'answers': answers,
        'specialist_budget': snapshot['implementation_review']['amount'],
        'specification_status': 'current' if brief else 'outdated' if spec else 'missing',
        'specification_revision': spec['revision'] if spec else None,
        'brief': brief,
    }


@app.post('/api/documents/{document_id}/priorities/{signature}/suggestion')
@llm.operation_budget
def suggest_priority(document_id: int, signature: str):
    config = llm.selection('priority')
    if not config:
        raise HTTPException(409, 'Выберите модель для оценки приоритета на вкладке «ИИ и расходы».')
    with connect() as db:
        context = priority_context(db, document_id, signature)
    try:
        suggestion = priorities.suggest(context, config, document_id)
    except llm.LLMError as error:
        raise HTTPException(502, str(error)) from None
    with connect() as db:
        latest = priority_context(db, document_id, signature)
        if latest != context:
            raise HTTPException(409, 'Данные сценария изменились во время оценки. Запросите оценку ещё раз.')
        stamp = priorities.source_stamp(latest['specification_revision'], latest['answers'].get('revision'), latest['specialist_budget'])
        return priorities.save_draft(db, document_id, signature, suggestion, stamp)


@app.get("/api/effects")
def all_effects(response: Response):
    response.headers['Cache-Control'] = 'no-store'
    with connect() as db:
        db.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
        ids = db.execute('SELECT DISTINCT document_id FROM effect_monitors ORDER BY document_id DESC').fetchall()
        result = []
        for item in ids:
            current = document(db, item['document_id'])
            result.extend({**entry, 'document_id': current['id'], 'document_name': current['name']}
                          for entry in effects.overview(db, current))
        return result


@app.get("/api/documents/{document_id}/effects")
def get_effects(document_id: int, response: Response):
    response.headers['Cache-Control'] = 'no-store'
    with connect() as db:
        return effects.overview(db, document(db, document_id, lock=True))


@app.get("/api/documents/{document_id}/effects/{signature}")
def get_effect(document_id: int, signature: str, response: Response):
    response.headers['Cache-Control'] = 'no-store'
    with connect() as db:
        return effects.view(db, document(db, document_id, lock=True), signature)


@app.put("/api/documents/{document_id}/effects/{signature}")
def save_effect(document_id: int, signature: str, request: effects.Setup):
    with connect() as db:
        return effects.save_setup(db, document(db, document_id, lock=True), signature, request)


@app.put("/api/documents/{document_id}/effects/{signature}/months/{month}")
def save_effect_month(document_id: int, signature: str, month: str, request: effects.Measurement):
    with connect() as db:
        return effects.save_month(db, document(db, document_id, lock=True), signature, month, request)


@app.delete("/api/documents/{document_id}/effects/{signature}/months/{month}")
def remove_effect_month(document_id: int, signature: str, month: str, request: effects.Revision):
    with connect() as db:
        return effects.change_deleted(db, document(db, document_id, lock=True), signature, month, request, True)


@app.post("/api/documents/{document_id}/effects/{signature}/months/{month}/restore")
def restore_effect_month(document_id: int, signature: str, month: str, request: effects.Revision):
    with connect() as db:
        return effects.change_deleted(db, document(db, document_id, lock=True), signature, month, request, False)


@app.get("/api/documents/{document_id}/findings/{finding_id}/specification")
def get_specification(document_id: int, finding_id: int, signature: str, response: Response):
    response.headers["Cache-Control"] = "no-store"
    with connect() as db:
        current = document(db, document_id, lock=True)
        finding = scenario(current, finding_id)
        if signature != implementation.scenario_key(finding):
            raise HTTPException(409, "Сценарий изменился. Обновите отчёт.")
        context = specification_context(db, current, finding)
        row = specifications.load(db, document_id, signature)
        versions = specifications.history(db, document_id, signature)
    return {"specification": specifications.public(row, context), "warnings": context["warnings"], "history": versions}


@app.get("/api/documents/{document_id}/findings/{finding_id}/specification/history/{revision}")
def specification_version(document_id: int, finding_id: int, revision: UUID, signature: str, response: Response):
    response.headers["Cache-Control"] = "no-store"
    with connect() as db:
        current = document(db, document_id)
        finding = scenario(current, finding_id)
        if implementation.scenario_key(finding) != signature:
            raise HTTPException(409, "Сценарий изменился. Обновите отчёт.")
        row = specifications.version(db, document_id, signature, revision)
        if not row:
            raise HTTPException(404, "Версия ТЗ не найдена.")
        return specifications.public(row, specification_context(db, current, finding))


@app.post("/api/documents/{document_id}/findings/{finding_id}/specification")
@llm.operation_budget
def generate_specification(document_id: int, finding_id: int, request: specifications.GenerateRequest):
    config = llm.selection("specification")
    if not config:
        raise HTTPException(409, "Выберите модель для ТЗ на вкладке «ИИ и расходы».")
    with connect() as db:
        current = document(db, document_id, lock=True)
        finding = scenario(current, finding_id)
        if request.signature != implementation.scenario_key(finding):
            raise HTTPException(409, "Сценарий изменился. Обновите отчёт.")
        previous = specifications.load(db, document_id, request.signature)
        if str(previous["revision"] if previous else None) != str(request.expected_revision):
            raise HTTPException(409, "Сохранённое ТЗ изменилось. Закройте окно и откройте его заново.")
        context = specification_context(db, current, finding)
    try:
        artifact = specifications.generate(context, request, config, document_id)
    except llm.LLMError as error:
        raise HTTPException(502, str(error) + " Прежнее ТЗ сохранено.") from None
    with connect() as db:
        current = document(db, document_id, lock=True)
        finding = scenario(current, finding_id)
        if implementation.scenario_key(finding) != request.signature:
            raise HTTPException(409, "Сценарий изменился во время генерации. Обновите отчёт.")
        latest = specification_context(db, current, finding)
        previous = specifications.load(db, document_id, request.signature)
        if specifications.digest(latest) != specifications.digest(context):
            raise HTTPException(409, "Исходные данные изменились во время генерации. ТЗ не заменено; повторите генерацию.")
        if str(previous["revision"] if previous else None) != str(request.expected_revision):
            raise HTTPException(409, "Другая генерация уже сохранила ТЗ. Откройте окно заново.")
        row = db.execute("""INSERT INTO scenario_specifications (document_id, scenario_key, revision, input_digest, artifact)
            VALUES (%s, %s, %s, %s, %s) ON CONFLICT (document_id, scenario_key) DO UPDATE
            SET revision = EXCLUDED.revision, input_digest = EXCLUDED.input_digest, artifact = EXCLUDED.artifact
            RETURNING revision, input_digest, artifact""",
            (document_id, request.signature, uuid4(), specifications.digest(context), Jsonb(artifact))).fetchone()
        db.execute("""INSERT INTO specification_versions (document_id, scenario_key, revision, input_digest, artifact)
                      VALUES (%s, %s, %s, %s, %s)""", (document_id, request.signature, row["revision"], row["input_digest"], Jsonb(row["artifact"])))
        versions = specifications.history(db, document_id, request.signature)
    return {"specification": specifications.public(row, context), "warnings": context["warnings"], "history": versions}


@app.put("/api/documents/{document_id}/findings/{finding_id}/clarifications")
def save_clarifications(document_id: int, finding_id: int, answers: clarifications.Answers):
    with connect() as db:
        current = document(db, document_id, lock=True)
        finding = scenario(current, finding_id)
        if implementation.scenario_key(finding) != answers.signature:
            raise HTTPException(409, "Сценарий изменился. Обновите отчёт.")
        return clarifications.save(db, document_id, answers)


@app.post("/api/documents/{document_id}/findings/{finding_id}/clarifications/analyze")
@llm.operation_budget
def analyze_clarifications(document_id: int, finding_id: int, answers: clarifications.Answers):
    config = llm.selection("clarification")
    if not config:
        raise HTTPException(409, "Выберите модель для ответов на вкладке «ИИ и расходы».")
    with connect() as db:
        current = document(db, document_id, lock=True)
        finding = scenario(current, finding_id)
        if implementation.scenario_key(finding) != answers.signature:
            raise HTTPException(409, "Сценарий изменился. Обновите отчёт.")
        saved = clarifications.save(db, document_id, answers)
    try:
        proposal = clarifications.propose(finding, answers, config, document_id)
    except llm.LLMError as error:
        raise HTTPException(502, str(error) + " Ответы сохранены, предыдущий расчёт не изменён.") from None
    with connect() as db:
        current = document(db, document_id, lock=True)
        if implementation.scenario_key(scenario(current, finding_id)) != answers.signature:
            raise HTTPException(409, "Сценарий изменился во время подготовки данных.")
        row = db.execute("""UPDATE scenario_clarifications SET proposal = %s WHERE document_id = %s
            AND scenario_key = %s AND revision = %s RETURNING revision, answers, context, proposal, updated_at""",
            (Jsonb(proposal), document_id, answers.signature, saved["revision"])).fetchone()
        if not row:
            raise HTTPException(409, "Ответы изменились во время анализа. Подготовьте данные заново.")
        return row


if DIST.is_dir():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(DIST / "index.html")

    @app.get("/implementation-review", include_in_schema=False)
    def review_page():
        return FileResponse(DIST / "index.html", headers={"Referrer-Policy": "no-referrer", "Cache-Control": "no-store"})

    @app.get("/review-worker.js", include_in_schema=False)
    def review_worker():
        return FileResponse(DIST / "review-worker.js", media_type="application/javascript",
                            headers={"Cache-Control": "no-cache"})
