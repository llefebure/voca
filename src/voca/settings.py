"""Central env-var configuration for the Voca backend (pydantic-settings).

One `Settings` model, constructed once per process via `get_settings()` (cached):
every env read — Supabase keys, the LLM lane, the log-request toggle, CORS
origins, the Logfire service name — resolves here. `validation_alias` choices
keep every historical env-var name working exactly as before, including
`LOGFIRE_SERVICE_NAME`, which the Logfire SDK also reads for itself.

The app's single `load_dotenv` resolves `src/voca/.env` robustly: that file
(generated per worktree by `scripts/worktree_env.py`) sits beside this module,
so the path is anchored to the package location instead of the CWD. Real
environment variables still win — python-dotenv never overrides already-set
vars, so Taskfile dotenv exports keep precedence. Defaults live below
(`ENV_DEFAULTS`), the same constants `scripts/worktree_env.py` writes into
the env file, so code and generator cannot drift apart.
"""

from functools import lru_cache
from pathlib import Path

from dotenv import load_dotenv
from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

# The backend env file lives beside the package source (`src/voca/.env`).
_ENV_FILE = Path(__file__).resolve().parent / ".env"
load_dotenv(_ENV_FILE)


ENV_DEFAULTS: dict[str, str] = {
    "LLM_BASE_URL": "http://localhost:11434/v1",
    "LLM_MODEL": "gemma4:31b-cloud",
    "LOGFIRE_SERVICE_NAME": "voca-backend",
    "VOCA_FRONTEND_URLS": "http://localhost:3000,http://127.0.0.1:3000",
}
"""Optional env vars by name, each paired with its default value.

Single source shared with `scripts/worktree_env.py`, which writes these
defaults into `src/voca/.env` when the lines are absent (`VOCA_LLM_LOG` has
no entry: its default is plain "off", typed bool). A pytest drift guard
(tests/test_settings.py) fails if either side re-hard-codes a value.
"""


class Settings(BaseSettings):
    """Every backend env var, by historical env-var name via validation aliases."""

    model_config = SettingsConfigDict(extra="ignore", populate_by_name=True)

    supabase_url: str
    """Supabase project URL."""

    supabase_service_role_key: str
    """Service-role key; the backend does admin tasks (bypasses RLS)."""

    supabase_db_url: str | None = None
    """Direct Postgres DSN for the agent-memory store; None → per-process fallback."""

    llm_model: str = ENV_DEFAULTS["LLM_MODEL"]
    """The one model every agent speaks through."""

    llm_base_url: str = ENV_DEFAULTS["LLM_BASE_URL"]
    """Ollama's OpenAI-compatible base URL."""

    llm_log_requests: bool = Field(default=False, validation_alias=AliasChoices("VOCA_LLM_LOG"))
    """Verbose LLM request logging; any truthy env spelling ("1", "true", …) enables it."""

    frontend_urls: str = Field(
        default=ENV_DEFAULTS["VOCA_FRONTEND_URLS"],
        validation_alias=AliasChoices("VOCA_FRONTEND_URLS"),
    )
    """Comma-separated CORS origins of allowed frontends; see `frontend_url_list`."""

    logfire_service_name: str = Field(
        default=ENV_DEFAULTS["LOGFIRE_SERVICE_NAME"],
        validation_alias=AliasChoices("LOGFIRE_SERVICE_NAME"),
    )
    """Service name passed to Logfire (`LOGFIRE_SERVICE_NAME`, the SDK's own var)."""

    @property
    def frontend_url_list(self) -> list[str]:
        """`VOCA_FRONTEND_URLS` split on commas, entries stripped, empties dropped."""
        return [url.strip() for url in self.frontend_urls.split(",") if url.strip()]


@lru_cache
def get_settings() -> Settings:
    """The process-wide Settings — constructed once, on first call."""
    return Settings()
