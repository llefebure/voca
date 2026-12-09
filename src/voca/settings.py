"""Central env-var configuration for the Voca backend (pydantic-settings).

One `Settings` model, constructed once per process via `get_settings()` (cached):
every env read — the Neon database connection, the auth-service URLs the JWT
verifier needs, the LLM lane, CORS origins, Logfire — resolves here.

Values arrive as plain environment variables — Python never loads dotenv
files itself. The Taskfile provides the backend env file (`src/voca/.env`,
generated per checkout by `scripts/worktree_env.py` from the linked Neon
branch) to each service it starts via its `dotenv:` entries; processes
started outside the Taskfile must export the vars themselves (the pytest
suite pre-seeds the required names, see `tests/conftest.py`). Defaults live
below (`ENV_DEFAULTS`), the same constants `scripts/worktree_env.py` writes
into the env file, so code and generator cannot drift apart.
"""

from functools import lru_cache
from urllib.parse import urlsplit

from pydantic import AliasChoices, Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

ENV_DEFAULTS: dict[str, str] = {
    "LLM_BASE_URL": "https://ollama.com/v1",
    "LLM_MODEL": "gemma4:31b",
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

    database_url: str
    """Neon/Lakebase Postgres (pooled) URL — all app data + the memory store."""

    database_url_unpooled: str | None = None
    """Direct (pooled-free) Postgres URL for migrations and admin work."""

    neon_auth_jwks_url: str
    """Managed Better Auth JWKS — the JWT verifier checks incoming tokens here."""

    neon_auth_base_url: str
    """Managed Better Auth base URL; its origin is the JWT issuer."""

    neon_data_api_url: str | None = None
    """PostgREST-compatible Data API URL (browser-side client); backend is direct Postgres."""

    llm_model: str = ENV_DEFAULTS["LLM_MODEL"]
    """The one model every agent speaks through."""

    llm_base_url: str = ENV_DEFAULTS["LLM_BASE_URL"]
    """Ollama's OpenAI-compatible base URL (direct cloud `/v1`; local overrides allowed)."""

    ollama_api_key: SecretStr | None = Field(
        default=None,
        validation_alias=AliasChoices("OLLAMA_API_KEY"),
    )
    """Ollama Cloud API key; sent as Authorization: Bearer by the provider."""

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

    @property
    def auth_issuer(self) -> str:
        """The JWT issuer: the origin of the Managed Better Auth base URL."""
        split = urlsplit(self.neon_auth_base_url)
        return f"{split.scheme}://{split.netloc}"


@lru_cache
def get_settings() -> Settings:
    """The process-wide Settings — constructed once, on first call."""
    return Settings()
