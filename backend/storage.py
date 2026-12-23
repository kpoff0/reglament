from contextlib import contextmanager
import os

import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

_pool = None


@contextmanager
def database_session():
    global _pool
    with ConnectionPool(
        conninfo=os.getenv("DATABASE_URL", ""),
        kwargs={"row_factory": dict_row, "connect_timeout": 5},
        min_size=1,
        max_size=4,
        timeout=30,
        open=False,
        check=ConnectionPool.check_connection,
    ) as pool:
        _pool = pool
        try:
            pool.wait(timeout=45)
            yield
        finally:
            _pool = None


def connect():
    if _pool is not None:
        return _pool.connection()
    return psycopg.connect(os.getenv("DATABASE_URL", ""), row_factory=dict_row, connect_timeout=5)


def initialize():
    with connect() as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS documents (
                id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                fingerprint char(64) NOT NULL UNIQUE,
                name text NOT NULL,
                source text NOT NULL,
                content text NOT NULL,
                report jsonb NOT NULL,
                estimate jsonb,
                created_at timestamptz NOT NULL DEFAULT now()
            )
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS automation_handoffs (
                request_id uuid PRIMARY KEY,
                document_id bigint NOT NULL REFERENCES documents(id),
                finding_id integer NOT NULL,
                payload jsonb NOT NULL,
                delivery jsonb NOT NULL,
                created_at timestamptz NOT NULL DEFAULT now()
            )
        """)
        db.execute("""
            CREATE INDEX IF NOT EXISTS automation_handoffs_scenario_idx
            ON automation_handoffs (document_id, finding_id, created_at DESC)
        """)
