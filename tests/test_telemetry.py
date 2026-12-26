"""Telemetry wiring tests: FastAPI request handling emits Logfire spans.

Fully offline — logfire never sends under pytest; the `capfire` fixture
captures spans in-process via its in-memory exporter. `LOGFIRE_SERVICE_NAME`
is set because capfire's own `configure()` build re-builds the resource.
"""

import httpx
import pytest
from logfire.testing import CaptureLogfire
from pydantic_ai.models.test import TestModel

from voca import main as voca_main
from voca.agents.onboarding_agent import onboarding_agent
from voca.agents.post_session_agent import post_session_agent
from voca.agents.tutor_agent import tutor_agent
from voca.services.telemetry import SERVICE_NAME

AUTH = {"Authorization": "Bearer valid-token"}


@pytest.fixture
async def client():
    transport = httpx.ASGITransport(app=voca_main.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as async_client:
        yield async_client


@pytest.fixture
def logfire_service_name(monkeypatch):
    monkeypatch.setenv("LOGFIRE_SERVICE_NAME", SERVICE_NAME)


def _agent_run_spans(spans):
    """Agent-run spans, selected by semantic operation rather than span title."""
    return [
        span
        for span in spans
        if span["attributes"].get("gen_ai.operation.name") == "invoke_agent"
    ]


def _assert_agent_role_name(spans, expected):
    run_spans = _agent_run_spans(spans)
    assert run_spans, f"no agent run spans among: {[span['name'] for span in spans]}"
    for span in run_spans:
        attrs = span["attributes"]
        assert attrs["gen_ai.agent.name"] == expected
        assert attrs["agent_name"] == expected
        assert attrs["logfire.msg"] == f"{expected} run"


def test_agent_role_names_are_explicit_and_stable():
    """Every production agent has a static Logfire role name."""
    assert tutor_agent.name == "voca-tutor"
    assert onboarding_agent.name == "voca-onboarding"
    assert post_session_agent.name == "voca-analyst"
    assert voca_main.translator_agent.name == "voca-translator"


@pytest.mark.asyncio
async def test_fastapi_request_emits_logfire_span(
    client, logfire_service_name, capfire: CaptureLogfire
):
    response = await client.get("/health")
    assert response.status_code == 200

    spans = capfire.exporter.exported_spans_as_dict(include_resources=True)
    health_spans = [span for span in spans if span["attributes"].get("http.route") == "/health"]
    assert health_spans, f"no /health spans among: {[span['name'] for span in spans]}"
    span = health_spans[0]
    assert span["name"] == "GET /health"
    assert span["attributes"]["http.method"] == "GET"
    assert span["resource"]["attributes"]["service.name"] == SERVICE_NAME


@pytest.mark.asyncio
async def test_chat_agent_run_span_carries_conversation_id(
    client, logfire_service_name, fake_store, capfire: CaptureLogfire
):
    """The tutor's agent run span is stamped with the DB session id as
    `gen_ai.conversation.id` — Logfire's conversation grouping contract."""
    fake_store.results[("sessions", "select")] = [
        {"id": "sess-42", "user_id": "user-1", "status": "active", "language": "es"}
    ]
    fake_store.results[("profiles", "select")] = [{"id": "user-1"}]

    with tutor_agent.override(model=TestModel(call_tools=[])):
        response = await client.post(
            "/chat", json={"message": "hola", "session_id": "sess-42"}, headers=AUTH
        )
    assert response.status_code == 200

    spans = capfire.exporter.exported_spans_as_dict(include_resources=True)
    _assert_agent_role_name(spans, "voca-tutor")
    run_spans = _agent_run_spans(spans)
    conversation_ids = {span["attributes"]["gen_ai.conversation.id"] for span in run_spans}
    assert conversation_ids == {"sess-42"}
    # The id is also spread to nested spans via OTel baggage.
    stamped = {
        span["attributes"]["gen_ai.conversation.id"]
        for span in spans
        if span["attributes"].get("gen_ai.conversation.id")
    }
    assert stamped == {"sess-42"}


@pytest.mark.asyncio
async def test_onboarding_agent_run_span_uses_role_name(
    client, logfire_service_name, fake_store, capfire: CaptureLogfire
):
    """Onboarding shares tutor_frames but must not inherit the `agent` name."""
    fake_store.results[("sessions", "select")] = [
        {
            "id": "sess-onb",
            "user_id": "user-1",
            "status": "active",
            "language": "es",
            "kind": "onboarding",
        }
    ]
    fake_store.results[("profiles", "select")] = [
        {"id": "user-1", "target_language": "es"}
    ]

    with onboarding_agent.override(model=TestModel(call_tools=[])):
        response = await client.post(
            "/chat", json={"message": "hola", "session_id": "sess-onb"}, headers=AUTH
        )
    assert response.status_code == 200

    spans = capfire.exporter.exported_spans_as_dict(include_resources=True)
    _assert_agent_role_name(spans, "voca-onboarding")


@pytest.mark.asyncio
async def test_post_session_agent_run_span_uses_unscrubbed_role_name(
    client, logfire_service_name, fake_store, capfire: CaptureLogfire
):
    """The analyst's name must not be redacted via Logfire's `session` pattern."""
    fake_store.results[("sessions", "select")] = [
        {"id": "sess-1", "user_id": "user-1", "status": "active", "language": "es"}
    ]
    fake_store.results[("transcripts", "select")] = [{"speaker": "user", "text": "hola"}]

    with post_session_agent.override(model=TestModel(call_tools=[])):
        response = await client.post(
            "/sessions/end", json={"session_id": "sess-1"}, headers=AUTH
        )
    assert response.status_code == 200, response.text

    spans = capfire.exporter.exported_spans_as_dict(include_resources=True)
    _assert_agent_role_name(spans, "voca-analyst")


@pytest.mark.asyncio
async def test_translator_agent_run_span_uses_role_name(
    client, logfire_service_name, capfire: CaptureLogfire
):
    with voca_main.translator_agent.override(model=TestModel()):
        response = await client.post(
            "/translate",
            json={"text": "hola", "source_lang": "es", "target_lang": "en"},
            headers=AUTH,
        )
    assert response.status_code == 200, response.text

    spans = capfire.exporter.exported_spans_as_dict(include_resources=True)
    _assert_agent_role_name(spans, "voca-translator")


@pytest.mark.asyncio
async def test_model_request_spans_capture_content(
    client, logfire_service_name, fake_store, capfire: CaptureLogfire
):
    """`include_content=True`: model-request spans expose the LLM messages
    (`gen_ai.input.messages`), so prompts/completions show in the Logfire UI."""
    fake_store.results[("sessions", "select")] = [
        {"id": "sess-42", "user_id": "user-1", "status": "active", "language": "es"}
    ]
    fake_store.results[("profiles", "select")] = [{"id": "user-1"}]

    with tutor_agent.override(model=TestModel(call_tools=[])):
        response = await client.post(
            "/chat", json={"message": "hola", "session_id": "sess-42"}, headers=AUTH
        )
    assert response.status_code == 200

    spans = capfire.exporter.exported_spans_as_dict(include_resources=True)
    content = [span for span in spans if span["attributes"].get("gen_ai.input.messages")]
    assert content, (
        f"no content-carrying spans among: "
        f"{[(span['name'], sorted(span['attributes'])) for span in spans]}"
    )
