"""Shared LLM configuration for all Voca agents (local Ollama server, OpenAI-compatible).

One lane, one model: every agent — the streaming tutor included — runs the same
cloud model. Native tool calling is what makes tutor-driven canvas panels
dependable, and the strong model does the tutor's job better too. Model settings
stay at their defaults; any "too slow" concern is raised from real use and
handled then, not pre-tuned here.
"""

from pydantic_ai.models.ollama import OllamaModel
from pydantic_ai.providers.ollama import OllamaProvider

from voca.settings import get_settings

_settings = get_settings()
LLM_MODEL_NAME = _settings.llm_model
LLM_BASE_URL = _settings.llm_base_url


def _build_provider() -> OllamaProvider:
    kwargs: dict = {"base_url": LLM_BASE_URL}
    if get_settings().llm_log_requests:
        # Optional verbose request logging for debugging (also silences nothing
        # otherwise; the default client has no hooks).
        import httpx

        async def log_request(request: httpx.Request) -> None:
            body = (await request.aread()).decode(errors="replace")
            print(f"[llm] {request.method} {request.url}\n[llm] body: {body}")

        kwargs["http_client"] = httpx.AsyncClient(event_hooks={"request": [log_request]})
    return OllamaProvider(**kwargs)


# The single model every Voca agent speaks through.
voca_model = OllamaModel(
    LLM_MODEL_NAME,
    provider=_build_provider(),
)
