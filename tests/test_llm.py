"""Offline LLM-provider wiring: direct Ollama Cloud URLs and Bearer auth.

No request is made here. These tests pin the OpenAI-compatible URL joins and
verify that Settings' SecretStr reaches the OpenAI client as the Authorization
header, while a keyless environment remains constructible for offline imports.
"""

import pytest

from voca.services.llm import _build_provider
from voca.settings import Settings


@pytest.fixture
def cloud_env(monkeypatch):
    """Deterministic defaults, independent of the developer's local LLM env."""
    for name in ("LLM_MODEL", "LLM_BASE_URL", "VOCA_LLM_LOG"):
        monkeypatch.delenv(name, raising=False)


def test_provider_uses_cloud_v1_urls_and_bearer_auth(cloud_env, monkeypatch):
    monkeypatch.setenv("OLLAMA_API_KEY", "test-secret")
    provider = _build_provider(Settings())

    assert str(provider.base_url) == "https://ollama.com/v1/"
    assert str(provider.client.base_url.join("chat/completions")) == (
        "https://ollama.com/v1/chat/completions"
    )
    assert str(provider.client.base_url.join("models")) == "https://ollama.com/v1/models"
    assert provider.client.auth_headers["Authorization"] == "Bearer test-secret"


def test_provider_constructs_without_a_key_for_offline_imports(cloud_env, monkeypatch):
    monkeypatch.delenv("OLLAMA_API_KEY", raising=False)
    provider = _build_provider(Settings())

    assert str(provider.base_url) == "https://ollama.com/v1/"
    assert provider.client.auth_headers["Authorization"].startswith("Bearer ")
