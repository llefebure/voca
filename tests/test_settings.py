"""Settings: the backend's single env-var front door.

`voca.settings.Settings` must keep every historical env-var name working
(conftest pre-seeds the required names before any import), resolve its
optional defaults from its `ENV_DEFAULTS`, construct exactly one instance
per process, and derive the JWT issuer from `NEON_AUTH_BASE_URL`.
`scripts/worktree_env.py` shares those defaults when it generates
`src/voca/.env`. The drift guard below fails if either side re-hard-codes a
value instead of deriving it.
"""

import pytest
from pydantic import ValidationError

from scripts import worktree_env
from voca.settings import Settings, get_settings

# The optional vars, cleared per test so a fresh Settings() reveals exactly the
# module defaults — regardless of a developer environment having set any of
# them (a worktree's src/voca/.env may have been loaded into os.environ).
OPTIONAL_ENV_VARS = (
    "DATABASE_URL_UNPOOLED",
    "NEON_DATA_API_URL",
    "LLM_MODEL",
    "LLM_BASE_URL",
    "OLLAMA_API_KEY",
    "VOCA_LLM_LOG",
    "VOCA_FRONTEND_URLS",
    "LOGFIRE_SERVICE_NAME",
)


@pytest.fixture
def bare_settings(monkeypatch):
    """A Settings built with every optional env var absent — pure defaults."""
    for name in OPTIONAL_ENV_VARS:
        monkeypatch.delenv(name, raising=False)
    return Settings()


# --- construction/cache contract ------------------------------------------------------


def test_get_settings_is_cached():
    # One instance per process (module-level clients are built from it once).
    assert get_settings() is get_settings()


def test_required_fields_read_the_env_names(bare_settings):
    # conftest.py pre-seeded the three names before any voca import.
    assert bare_settings.database_url == "postgresql://dummy:dummy@localhost:5432/dummy"
    assert bare_settings.neon_auth_jwks_url == "https://dummy.neon.example/jwks.json"
    assert bare_settings.neon_auth_base_url == "https://dummy.neon.example"


def test_missing_database_url_raises(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    with pytest.raises(ValidationError):
        Settings()


def test_missing_neon_auth_urls_raise(monkeypatch):
    monkeypatch.delenv("NEON_AUTH_JWKS_URL", raising=False)
    with pytest.raises(ValidationError):
        Settings()
    monkeypatch.setenv("NEON_AUTH_JWKS_URL", "https://dummy.neon.example/jwks.json")
    monkeypatch.delenv("NEON_AUTH_BASE_URL", raising=False)
    with pytest.raises(ValidationError):
        Settings()


# --- defaults -----------------------------------------------------------------------


def test_optional_defaults(bare_settings):
    assert bare_settings.database_url_unpooled is None
    assert bare_settings.neon_data_api_url is None
    assert bare_settings.llm_model == "gemma4:31b"
    assert bare_settings.llm_base_url == "https://ollama.com/v1"
    assert bare_settings.ollama_api_key is None
    assert bare_settings.llm_log_requests is False
    assert bare_settings.logfire_service_name == "voca-backend"


def test_frontend_urls_default_is_comma_split(bare_settings):
    assert bare_settings.frontend_urls == "http://localhost:3000,http://127.0.0.1:3000"
    assert bare_settings.frontend_url_list == [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    ]


def test_auth_issuer_is_the_base_url_origin(bare_settings):
    assert bare_settings.auth_issuer == "https://dummy.neon.example"


# --- env-var aliases (historical names keep working) ---------------------------------


def test_frontend_urls_env_alias(monkeypatch):
    monkeypatch.setenv("VOCA_FRONTEND_URLS", "http://app.test:4000, http://127.0.0.1:4000 ,")
    settings = Settings()
    assert settings.frontend_url_list == ["http://app.test:4000", "http://127.0.0.1:4000"]


def test_llm_log_env_alias_is_a_real_bool(monkeypatch):
    monkeypatch.setenv("VOCA_LLM_LOG", "1")
    assert Settings().llm_log_requests is True
    monkeypatch.setenv("VOCA_LLM_LOG", "0")
    assert Settings().llm_log_requests is False


def test_logfire_service_name_env_alias(monkeypatch):
    monkeypatch.setenv("LOGFIRE_SERVICE_NAME", "voca-under-test")
    assert Settings().logfire_service_name == "voca-under-test"


def test_unpooled_url_env_alias(monkeypatch):
    monkeypatch.setenv("DATABASE_URL_UNPOOLED", "postgresql://postgres@127.0.0.1/db")
    assert Settings().database_url_unpooled == "postgresql://postgres@127.0.0.1/db"


def test_llm_env_aliases(monkeypatch):
    monkeypatch.setenv("LLM_MODEL", "other-model")
    monkeypatch.setenv("LLM_BASE_URL", "http://other-host/v1")
    settings = Settings()
    assert settings.llm_model == "other-model"
    assert settings.llm_base_url == "http://other-host/v1"


def test_ollama_api_key_env_alias_is_secret(monkeypatch):
    monkeypatch.setenv("OLLAMA_API_KEY", "test-secret")
    settings = Settings()
    assert settings.ollama_api_key is not None
    assert settings.ollama_api_key.get_secret_value() == "test-secret"
    assert "test-secret" not in repr(settings)


# --- script drift guard --------------------------------------------------------------


def test_worktree_env_script_defaults_match_settings(bare_settings):
    """scripts/worktree_env.py and Settings share their defaults (`ENV_DEFAULTS`)."""
    assert worktree_env.LLM_ENV_DEFAULTS == {
        "LLM_BASE_URL": bare_settings.llm_base_url,
        "LLM_MODEL": bare_settings.llm_model,
    }
    assert worktree_env.LOGFIRE_ENV_DEFAULTS == {
        "LOGFIRE_SERVICE_NAME": bare_settings.logfire_service_name,
    }
