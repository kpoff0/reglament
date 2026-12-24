"""Persisted reanalysis jobs with resumable, per-fragment checkpoints."""
from decimal import Decimal
import logging
from threading import BoundedSemaphore
from uuid import uuid4

from fastapi import HTTPException
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb

from . import llm
from .storage import connect

LOCK = 27361042
logger = logging.getLogger(__name__)
_workers = BoundedSemaphore(2)


class Paused(Exception):
    pass


def recover():
    with connect() as db:
        db.execute("""UPDATE analysis_jobs SET status='paused', message='Сервер перезапущен. Продолжите проверку.'
                      WHERE status IN ('queued','running','stopping') AND pg_try_advisory_xact_lock(%s, hashtext(id::text))""", (LOCK,))


def latest(document_id):
    with connect() as db:
        job = db.execute("""SELECT id, created_at, status, message, checkpoint->>'total' AS total,
                            coalesce((checkpoint->>'completed')::integer, 0) AS completed
                            FROM analysis_jobs WHERE document_id=%s ORDER BY created_at DESC, id DESC LIMIT 1""",
                         (document_id,)).fetchone()
    return {"job": job}


def start(document_id):
    job_id = uuid4()
    try:
        with connect() as db:
            row = db.execute("""INSERT INTO analysis_jobs (id, document_id, status)
                             SELECT %s,id,'queued' FROM documents WHERE id=%s RETURNING id""", (job_id, document_id)).fetchone()
            if not row:
                raise HTTPException(404, "Документ не найден.")
    except UniqueViolation:
        raise HTTPException(409, "Проверка этого документа уже выполняется.") from None
    return job_id


def stop(document_id, job_id):
    with connect() as db:
        row = db.execute("""UPDATE analysis_jobs SET status=CASE WHEN status='queued' THEN 'paused' ELSE 'stopping' END
                       WHERE id=%s AND document_id=%s AND status IN ('queued','running') RETURNING id""", (job_id, document_id)).fetchone()
    if not row:
        raise HTTPException(409, "Проверка уже остановлена или завершена.")


def resume(document_id, job_id):
    try:
        with connect() as db:
            row = db.execute("""UPDATE analysis_jobs SET status='queued', message='' WHERE id=%s AND document_id=%s
                             AND status='paused' AND id=(SELECT id FROM analysis_jobs WHERE document_id=%s
                             ORDER BY created_at DESC, id DESC LIMIT 1) RETURNING id""", (job_id, document_id, document_id)).fetchone()
            if not row:
                raise HTTPException(409, "Продолжить можно только последний приостановленный анализ.")
    except UniqueViolation:
        raise HTTPException(409, "Проверка уже выполняется.") from None


class Checkpoint:
    def __init__(self, job_id, saved):
        self.id = job_id
        self.saved = saved
        self.meter = llm.UsageMeter(limit=llm.budget_limit("LLM_OPERATION_BUDGET_USD"),
                                    spent=Decimal(saved.get("spent", "0")), unknown=saved.get("unknown", 0))

    def check(self, db=None):
        if db is None:
            with connect() as connection:
                self.check(connection)
            return
        status = db.execute("SELECT status FROM analysis_jobs WHERE id=%s FOR UPDATE", (self.id,)).fetchone()
        if not status or status["status"] != "running":
            raise Paused("Проверка приостановлена. Готовые фрагменты сохранены.")

    def bind(self, digest):
        if self.saved.get("input_digest", digest) != digest:
            raise Paused("Текст, модели или обратная связь изменились. Запустите новую проверку.")
        self.saved["input_digest"] = digest

    def ready(self, visual_reviews, total):
        self.saved.update(visual_reviews=visual_reviews, total=total)
        self.save()

    def fragment(self, answer):
        self.saved.setdefault("answers", []).append(answer)
        self.save()

    def visual(self, reading):
        self.saved.setdefault("visual_reviews", []).append(reading)
        self.save()

    def save(self):
        self.saved.update(spent=str(self.meter.spent), unknown=self.meter.unknown, completed=len(self.saved.get("answers", [])))
        with connect() as db:
            db.execute("UPDATE analysis_jobs SET checkpoint=%s WHERE id=%s", (Jsonb(self.saved), self.id))

    def complete(self, db, message):
        db.execute("""UPDATE analysis_jobs SET status='complete', message=%s,
                      checkpoint=checkpoint-'answers'-'visual_reviews' WHERE id=%s""", (message, self.id))


def worker(job_id, runner):
    with _workers, connect(dedicated=True) as guard:
        locked = guard.execute("SELECT pg_try_advisory_lock(%s, hashtext(%s::text)) AS locked", (LOCK, job_id)).fetchone()["locked"]
        guard.commit()
        if not locked:
            return
        try:
            run_job(job_id, runner)
        finally:
            guard.execute("SELECT pg_advisory_unlock(%s, hashtext(%s::text))", (LOCK, job_id))


def run_job(job_id, runner):
    with connect() as db:
        row = db.execute("""UPDATE analysis_jobs SET status='running' WHERE id=%s AND status='queued'
                            RETURNING document_id, checkpoint""", (job_id,)).fetchone()
    if not row:
        return
    checkpoint = None
    try:
        checkpoint = Checkpoint(job_id, row["checkpoint"])
        with llm.track_usage(checkpoint.meter):
            runner(row["document_id"], checkpoint)
        return
    except (Paused, llm.BudgetError) as error:
        message = str(error)
    except HTTPException as error:
        message = str(error.detail)
    except Exception:
        logger.exception("Background reanalysis failed")
        message = "Ошибка проверки. Сохранённые фрагменты можно использовать при продолжении."
    if checkpoint:
        checkpoint.save()
    with connect() as db:
        db.execute("UPDATE analysis_jobs SET status='paused', message=%s WHERE id=%s", (message, job_id))
