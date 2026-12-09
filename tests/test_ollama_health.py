"""Offline coverage for the Ollama Cloud `/models` health probe."""

from types import SimpleNamespace

import pytest

from voca import main as voca_main
from voca.settings import Settings


class FakeAsyncClient:
    """Captures the request the health route would make; no network."""

    response = SimpleNamespace(status_code=200)
    error: Exception | None = None
    calls: list[dict] = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return None

    async def get(self, url, *, headers=None, timeout=None):
        type(self).calls.append({"url": url, "headers": headers, "timeout": timeout})
        if type(self).error is not None:
            raise type(self).error
        return type(self).response


@pytest.fixture(autouse=True)
def reset_fake_client():
    FakeAsyncClient.response = SimpleNamespace(status_code=200)
    FakeAsyncClient.error = None
    FakeAsyncClient.calls = []


def install_fakes(monkeypatch, settings: Settings) -> None:
    monkeypatch.setattr(voca_main, "get_settings", lambda: settings)
    monkeypatch.setattr(voca_main.httpx, "AsyncClient", FakeAsyncClient)


@pytest.mark.asyncio
async def test_ollama_health_uses_cloud_models_url_and_bearer_auth(monkeypatch):
    install_fakes(
        monkeypatch,
        Settings(llm_base_url="https://ollama.com/v1", ollama_api_key="test-secret"),
    )

    result = await voca_main.ollama_health()

    assert result == {"status": "ok", "ollama_reachable": True}
    assert FakeAsyncClient.calls == [
        {
            "url": "https://ollama.com/v1/models",
            "headers": {"Authorization": "Bearer test-secret"},
            "timeout": 2.0,
        }
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("status_code", [401, 403, 404, 500])
async def test_ollama_health_marks_non_2xx_responses_unhealthy(monkeypatch, status_code):
    install_fakes(
        monkeypatch,
        Settings(llm_base_url="https://ollama.com/v1", ollama_api_key="test-secret"),
    )
    FakeAsyncClient.response = SimpleNamespace(status_code=status_code)

    result = await voca_main.ollama_health()

    assert result == {"status": "error", "ollama_reachable": False}


@pytest.mark.asyncio
async def test_ollama_health_omits_authorization_without_a_key(monkeypatch):
    install_fakes(monkeypatch, Settings(ollama_api_key=None))

    await voca_main.ollama_health()

    assert FakeAsyncClient.calls[0]["headers"] == {}


@pytest.mark.asyncio
async def test_ollama_health_never_reflects_credential_bearing_exceptions(monkeypatch):
    install_fakes(
        monkeypatch,
        Settings(ollama_api_key="test-secret"),
    )
    FakeAsyncClient.error = RuntimeError("request failed with test-secret")

    result = await voca_main.ollama_health()

    assert result["status"] == "error"
    assert "test-secret" not in str(result)
