"""Run the E2E API with a loopback-only fake OpenRouter endpoint."""

import os
import re

import uvicorn

from backend import llm


url = os.environ["REGLATRIX_E2E_OPENROUTER_URL"]
if not re.fullmatch(r"http://127\.0\.0\.1:[0-9]{1,5}", url):
    raise SystemExit("The test provider must listen on loopback.")
llm.BASE = url
uvicorn.run("backend.main:app", host="127.0.0.1", port=0, use_colors=False)
