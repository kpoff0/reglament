from contextlib import asynccontextmanager
from decimal import Decimal
from hashlib import sha256
import os
from pathlib import Path
from typing import Annotated
import zipfile

from dotenv import load_dotenv
from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from psycopg.types.json import Jsonb
import httpx
import rarfile

from . import handoff
from .analysis import analyze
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
        yield


app = FastAPI(title="Регламент", lifespan=lifespan)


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
        existing = db.execute("SELECT id, name FROM documents WHERE fingerprint = %s", (fingerprint,)).fetchone()
        if existing:
            results["duplicates"].append(existing)
            return
    content = extract_text(name, data)
    report = analyze(content)
    with connect() as db:
        row = db.execute("""
            INSERT INTO documents (fingerprint, name, source, content, report)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (fingerprint) DO NOTHING
            RETURNING id, name
        """, (fingerprint, name, source, content, Jsonb(report))).fetchone()
        if row:
            results["imported"].append(row)
        else:
            existing = db.execute("SELECT id, name FROM documents WHERE fingerprint = %s", (fingerprint,)).fetchone()
            results["duplicates"].append(existing)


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
    return {"database": "postgresql", "model": bool(os.getenv("OLLAMA_URL") and os.getenv("OLLAMA_MODEL"))}


@app.get("/api/documents")
def documents():
    with connect() as db:
        return db.execute("""
            SELECT id, name, source, created_at, report->>'mode' AS mode,
                   jsonb_array_length(report->'findings') AS findings,
                   (SELECT count(*) FROM jsonb_array_elements(report->'findings') AS item
                     WHERE item->>'kind' = 'bottleneck') AS bottlenecks,
                   CASE WHEN estimate IS NULL OR estimate = '{}'::jsonb THEN false ELSE true END AS estimated
            FROM documents ORDER BY id DESC
        """).fetchall()


def document(db, document_id, lock=False):
    query = "SELECT id, name, source, created_at, report, estimate FROM documents WHERE id = %s"
    row = db.execute(query + (" FOR UPDATE" if lock else ""), (document_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Документ не найден.")
    row["estimate"] = row["estimate"] or {}
    return row


@app.get("/api/documents/{document_id}")
def get_document(document_id: int):
    with connect() as db:
        return document(db, document_id)


def scenario(current, finding_id):
    match = next((item for item in current["report"]["findings"] if item["id"] == finding_id), None)
    if match is None:
        raise HTTPException(404, "Сценарий не найден.")
    return match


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
            "preview": preview, "history": [handoff.public_handoff(row) for row in records]}


@app.post("/api/documents/{document_id}/findings/{finding_id}/handoff")
def handoff_submit(document_id: int, finding_id: int, request: handoff.HandoffRequest):
    config = handoff.settings()
    with connect() as db:
        previous = handoff.previously_saved(db, document_id, finding_id, request)
        if previous:
            return handoff.public_handoff(previous)
        current = document(db, document_id, lock=True)
        recipients = handoff.reserve(db, current, scenario(current, finding_id), request, config)
        if recipients is None:
            return handoff.public_handoff(handoff.previously_saved(db, document_id, finding_id, request))
    handoff.dispatch(request, recipients, config)
    with connect() as db:
        return handoff.public_handoff(handoff.saved_handoff(db, request.request_id))


@app.post("/api/import")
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
def import_demo():
    results = new_results()
    ingest("Регламент ремонта оборудования.txt", (ROOT / "backend" / "demo.txt").read_bytes(), "demo", results)
    return public_results(results)


@app.post("/api/import/source")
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
def reanalyze(document_id: int):
    if not (os.getenv("OLLAMA_URL") and os.getenv("OLLAMA_MODEL")):
        raise HTTPException(409, "Локальная модель не настроена.")
    with connect() as db:
        row = db.execute("SELECT content FROM documents WHERE id = %s", (document_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Документ не найден.")
    report = analyze(row["content"], use_model=True)
    with connect() as db:
        previous = document(db, document_id, lock=True)
        old_ids = {(f["title"], f["excerpt"]): str(f["id"]) for f in previous["report"]["findings"]}
        retained = {}
        for finding in report["findings"]:
            old_id = old_ids.get((finding["title"], finding["excerpt"]))
            if old_id in previous["estimate"]:
                retained[str(finding["id"])] = previous["estimate"][old_id]
        db.execute("UPDATE documents SET report = %s, estimate = %s WHERE id = %s",
                   (Jsonb(report), Jsonb(retained), document_id))
        return document(db, document_id)


class Estimate(BaseModel):
    frequency: int = Field(gt=0, le=1_000_000)
    before: Decimal = Field(gt=0, le=100_000, max_digits=10, decimal_places=2)
    after: Decimal = Field(ge=0, le=100_000, max_digits=10, decimal_places=2)
    hourly_cost: Decimal = Field(ge=0, le=10_000_000, max_digits=12, decimal_places=2)
    monthly_cost: Decimal = Field(default=0, ge=0, le=1_000_000_000, max_digits=13, decimal_places=2)
    implementation_cost: Decimal = Field(default=0, ge=0, le=1_000_000_000, max_digits=13, decimal_places=2)


@app.put("/api/documents/{document_id}/estimate/{finding_id}")
def estimate(document_id: int, finding_id: int, assumptions: Estimate):
    if assumptions.after > assumptions.before:
        raise HTTPException(422, "Время после автоматизации должно быть не больше исходного.")
    hours = assumptions.frequency * (assumptions.before - assumptions.after) / 60
    gross = hours * assumptions.hourly_cost
    net = gross - assumptions.monthly_cost
    result = {
        "inputs": assumptions.model_dump(mode="json"),
        "hours": float(round(hours, 2)),
        "gross": float(round(gross, 2)),
        "net": float(round(net, 2)),
        "year_one": float(round(net * 12 - assumptions.implementation_cost, 2)),
        "payback": float(round(assumptions.implementation_cost / net, 2)) if net > 0 else None,
    }
    with connect() as db:
        current = document(db, document_id, lock=True)
        scenario(current, finding_id)
        current["estimate"][str(finding_id)] = result
        db.execute("UPDATE documents SET estimate = %s WHERE id = %s", (Jsonb(current["estimate"]), document_id))
    return result


if DIST.is_dir():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(DIST / "index.html")
