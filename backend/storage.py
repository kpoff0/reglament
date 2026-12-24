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
            CREATE TABLE IF NOT EXISTS app_settings (
                name text PRIMARY KEY,
                value jsonb NOT NULL
            )
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS llm_usage (
                id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                created_at timestamptz NOT NULL DEFAULT now(),
                account_id text NOT NULL,
                model text NOT NULL,
                task text NOT NULL,
                document_id bigint,
                prompt_tokens integer,
                completion_tokens integer,
                cost numeric(18, 10),
                status text NOT NULL,
                duration_ms integer NOT NULL
            )
        """)
        db.execute("CREATE INDEX IF NOT EXISTS llm_usage_created_idx ON llm_usage (created_at)")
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
            CREATE TABLE IF NOT EXISTS finding_feedback (
                document_id bigint NOT NULL REFERENCES documents(id),
                scenario_key char(64) NOT NULL,
                decision text NOT NULL CHECK (decision IN ('rejected', 'accepted')),
                reason text NOT NULL DEFAULT '',
                snapshot jsonb NOT NULL,
                updated_at timestamptz NOT NULL DEFAULT now(),
                PRIMARY KEY (document_id, scenario_key)
            )
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS scenario_clarifications (
                document_id bigint NOT NULL REFERENCES documents(id),
                scenario_key char(64) NOT NULL,
                revision uuid NOT NULL,
                answers jsonb NOT NULL,
                context text NOT NULL DEFAULT '',
                proposal jsonb,
                updated_at timestamptz NOT NULL DEFAULT now(),
                PRIMARY KEY (document_id, scenario_key)
            )
        """)
        db.execute("ALTER TABLE documents ADD COLUMN IF NOT EXISTS visuals jsonb NOT NULL DEFAULT '[]'::jsonb")
        db.execute("""
            CREATE TABLE IF NOT EXISTS effect_monitors (
                id uuid PRIMARY KEY,
                document_id bigint NOT NULL REFERENCES documents(id),
                scenario_key char(64) NOT NULL,
                revision uuid NOT NULL,
                started_on date NOT NULL,
                scenario_snapshot jsonb NOT NULL,
                forecast jsonb NOT NULL,
                forecast_digest char(64) NOT NULL,
                actual_implementation_cost numeric(13,2) CHECK (actual_implementation_cost >= 0),
                note text NOT NULL DEFAULT '',
                created_at timestamptz NOT NULL DEFAULT now(),
                updated_at timestamptz NOT NULL DEFAULT now(),
                UNIQUE (document_id, scenario_key)
            )
        """)
        db.execute("""
            ALTER TABLE effect_monitors ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'running'
                CHECK (status IN ('running', 'completed'))
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS effect_months (
                monitor_id uuid NOT NULL REFERENCES effect_monitors(id),
                month date NOT NULL CHECK (extract(day FROM month) = 1),
                revision uuid NOT NULL,
                inputs jsonb NOT NULL,
                measurement_note text NOT NULL,
                deleted_at timestamptz,
                created_at timestamptz NOT NULL DEFAULT now(),
                updated_at timestamptz NOT NULL DEFAULT now(),
                PRIMARY KEY (monitor_id, month)
            )
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS scenario_priorities (
                document_id bigint NOT NULL REFERENCES documents(id),
                scenario_key char(64) NOT NULL,
                revision uuid NOT NULL,
                complexity text CHECK (complexity IN ('low', 'medium', 'high')),
                risk text CHECK (risk IN ('low', 'medium', 'high')),
                budget numeric(13,2) CHECK (budget >= 0),
                budget_is_estimate boolean NOT NULL DEFAULT false,
                note text NOT NULL DEFAULT '',
                ai_details jsonb,
                PRIMARY KEY (document_id, scenario_key)
            )
        """)
        db.execute("ALTER TABLE scenario_priorities ADD COLUMN IF NOT EXISTS budget_is_estimate boolean NOT NULL DEFAULT false")
        db.execute("ALTER TABLE scenario_priorities ADD COLUMN IF NOT EXISTS ai_details jsonb")
        db.execute("""
            CREATE TABLE IF NOT EXISTS scenario_priority_drafts (
                document_id bigint NOT NULL REFERENCES documents(id),
                scenario_key char(64) NOT NULL,
                id uuid NOT NULL,
                details jsonb NOT NULL,
                PRIMARY KEY (document_id, scenario_key)
            )
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS scenario_specifications (
                document_id bigint NOT NULL REFERENCES documents(id),
                scenario_key char(64) NOT NULL,
                revision uuid NOT NULL,
                input_digest char(64) NOT NULL,
                artifact jsonb NOT NULL,
                PRIMARY KEY (document_id, scenario_key)
            )
        """)
        db.execute("""
            CREATE INDEX IF NOT EXISTS automation_handoffs_scenario_idx
            ON automation_handoffs (document_id, finding_id, created_at DESC)
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS implementation_reviews (
                handoff_id uuid PRIMARY KEY REFERENCES automation_handoffs(request_id),
                token text NOT NULL UNIQUE,
                scenario_key text NOT NULL,
                inbox_id uuid,
                amount numeric(13, 2),
                note text,
                submitted_at timestamptz,
                read_at timestamptz
            )
        """)
        db.execute("""
            CREATE INDEX IF NOT EXISTS implementation_reviews_inbox_idx
            ON implementation_reviews (inbox_id, submitted_at DESC)
            WHERE submitted_at IS NOT NULL
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS review_push_subscriptions (
                inbox_id uuid NOT NULL,
                endpoint text NOT NULL,
                subscription jsonb NOT NULL,
                PRIMARY KEY (inbox_id, endpoint)
            )
        """)
