"""Logfire (OpenTelemetry) telemetry for the FastAPI backend.

`configure_telemetry(app)` is called once in `voca.main` at import time, before
serving. FastAPI request handling, outgoing httpx calls (Neon, Ollama), and
Pydantic AI agent runs (voca-tutor, voca-onboarding, voca-analyst,
voca-translator) then all appear as spans; each agent declares its stable
role name at construction. Python `logging` records from `voca.*` loggers are
routed through Logfire too.

Content capture: Pydantic AI instrumentation records LLM prompt/completion
content (`include_content=True`), so the conversation text sent to Ollama and
received from it appears on the model-request spans in the Logfire UI. HTTP
request bodies/headers are NOT captured (httpx is instrumented without
`capture_all`). The console exporter is off — the Logfire UI is the view.

The service name comes from `LOGFIRE_SERVICE_NAME` (the Logfire SDK's own env
var; read centrally via `voca.settings` along with every other backend env
var, see `src/voca/.env`; default "voca-backend").

Offline safety: logfire disables sending while running under pytest by default
(`PYTEST_VERSION` guard in the SDK), so the test suite stays hermetic; tests
that assert on spans use the `capfire` fixture (see tests/test_telemetry.py).
Export is also never enabled merely because the process runs — configuring on
a machine without Logfire credentials (no `logfire auth`, no `LOGFIRE_TOKEN`)
silently keeps export off (`send_to_logfire="if-token-present"`) instead of
raising `LogfireConfigError` and taking backend startup down with it.
"""

import logging

import logfire
from fastapi import FastAPI

from voca.settings import get_settings

SERVICE_NAME = get_settings().logfire_service_name

_configured = False


def configure_telemetry(app: FastAPI) -> None:
    """Configure Logfire once per process and attach every instrumentor.

    Must run before the app starts serving and before any agent runs; a second
    call is a no-op so re-imports (e.g. pytest sessions) never double-instrument.
    """
    global _configured
    if _configured:
        return

    logfire.configure(
        service_name=SERVICE_NAME,
        console=False,
        # Best-effort: a machine without logging credentials (no `logfire
        # auth`, no LOGFIRE_TOKEN) must still boot the app — local telemetry
        # keeps running, export is simply never enabled. The default makes
        # configure() raise LogfireConfigError, killing backend startup.
        send_to_logfire="if-token-present",
    )
    logfire.instrument_fastapi(app)
    # httpx instrumenting is library-wide: covers Neon Auth/Data API calls and
    # Ollama requests (pydantic-ai's OpenAI-compatible model transport incl.).
    logfire.instrument_httpx()
    logfire.instrument_pydantic_ai(include_content=True)
    # Route stdlib `logging` records (e.g. logger.exception in voca.main) through.
    logging.getLogger().addHandler(logfire.LogfireLoggingHandler())

    _configured = True
