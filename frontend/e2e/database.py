"""Create and remove only the schema owned by this browser test."""

import os
import re
import sys

import psycopg
from psycopg import sql


action = sys.argv[1]
schema = os.environ["REGLATRIX_E2E_SCHEMA"]
if action not in {"create", "drop"} or not re.fullmatch(r"e2e_[a-f0-9]{32}", schema):
    raise SystemExit("Invalid browser test schema or action.")
with psycopg.connect(os.environ["REGLATRIX_E2E_DATABASE_URL"], connect_timeout=5) as db:
    if db.info.dbname != "reglatrix_e2e":
        raise SystemExit("Browser tests require the dedicated reglatrix_e2e database.")
    name = sql.Identifier(schema)
    if action == "create":
        db.execute(sql.SQL("CREATE SCHEMA {}").format(name))
    else:
        db.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(name))
