"""Agent wiring tests: prompt construction, output schemas, and tool behavior.

Fully offline: instructions functions run against a stub RunContext, agent runs
use pydantic-ai's TestModel (no LLM calls), and the tutor's tools run with fake
DB callbacks. Static prompt prose lives in src/voca/prompts/**.md — rule-block
assertions read it via `voca.prompts.load`.
"""

import ast
import asyncio
from collections.abc import Callable
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from pydantic_ai import capture_run_messages
from pydantic_ai.models.test import TestModel
from pydantic_ai_harness.memory import InMemoryMemoryStore

import voca.prompts
from voca.agents.onboarding_agent import onboarding_system_prompt
from voca.agents.post_session_agent import (
    CardGrade,
    PostSessionDeps,
    PostSessionResult,
    post_session_agent,
    post_session_instructions,
)
from voca.agents.tutor_agent import (
    TutorDeps,
    build_panel,
    execute_leaked,
    hide_panel,
    parse_tool_leak,
    show_panel,
    tutor_agent,
    tutor_system_prompt,
)
from voca.prompts import load
from voca.services import memory as memory_service


class _StubRunContext:
    """Just enough of pydantic-ai's RunContext for instructions/tool functions."""

    def __init__(self, deps: dict) -> None:
        self.deps = deps


def tutor_deps(**overrides) -> TutorDeps:
    """A full TutorDeps fixture; overrides patch individual fields."""
    base: TutorDeps = {
        "user_id": "user-1",
        "session_id": "session-1",
        "user_profile": {
            "target_language": "es",
        },
        "due_cards": [],
        "events": asyncio.Queue(),
        "record_event": None,
    }
    base.update(overrides)
    return base


async def drained(queue: asyncio.Queue) -> list[dict[str, Any]]:
    """All events pushed to a queue so far (non-blocking)."""
    items: list[dict[str, Any]] = []
    while not queue.empty():
        items.append(queue.get_nowait())
    return items


MENU_MARKDOWN = "| Plato | Precio |\n| :--- | :--- |\n| Tacos | 60 |"

# The prompt markdown files, relative to src/voca/prompts (README.md documents
# the convention and is never sent to a model).
_PROMPTS_DIR = Path(voca.prompts.__file__).resolve().parent


def test_every_prompt_file_resolves_non_empty():
    md_files = sorted(p for p in _PROMPTS_DIR.rglob("*.md") if p.name != "README.md")
    assert md_files, "no prompt files found"
    for path in md_files:
        assert load(*path.relative_to(_PROMPTS_DIR).parts).strip(), f"empty: {path}"


def test_every_agent_construction_declares_an_explicit_name():
    """Logfire agent identity must never fall back to call-frame inference."""
    package_root = Path(voca.prompts.__file__).resolve().parent.parent
    agent_calls = []
    for path in sorted(package_root.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Name)
                and node.func.id == "Agent"
            ):
                agent_calls.append((path, node))

    assert agent_calls, f"no Agent constructions found under {package_root}"
    missing_names = []
    for path, call in agent_calls:
        name = next((kw.value for kw in call.keywords if kw.arg == "name"), None)
        if not (
            isinstance(name, ast.Constant)
            and isinstance(name.value, str)
            and name.value.strip()
        ):
            missing_names.append(f"{path.relative_to(package_root)}:{call.lineno}")
    assert not missing_names, f"Agent construction without a literal name=: {missing_names}"


# --- Tutor prompts -------------------------------------------------------------------


def test_tutor_prompt_includes_profile_and_conversational_rules():
    prompt = tutor_system_prompt(_StubRunContext(tutor_deps()))
    assert "LEARNER PROFILE" in prompt
    assert "Spanish" in prompt
    assert "casual conversation" in prompt
    assert "NEVER attach example phrases" in prompt
    assert "show_panel" in prompt and "hide_panel" in prompt
    assert "SIDE PANEL" in prompt and "OUT of your chat turns" in prompt


def test_tutor_prompt_without_profile_names_no_language():
    prompt = tutor_system_prompt(_StubRunContext(tutor_deps(user_profile={})))
    assert "LEARNER PROFILE" in prompt


def test_tutor_prompt_weaves_due_cards_into_small_talk():
    prompt = tutor_system_prompt(
        _StubRunContext(
            tutor_deps(due_cards=[{"id": "c1", "front": "quisiera", "back": "I would like"}])
        )
    )
    assert "REVIEW CARDS" in prompt and "quisiera" in prompt


def test_prompt_without_due_cards_omits_the_block():
    prompt = tutor_system_prompt(_StubRunContext(tutor_deps()))
    assert "REVIEW CARDS" not in prompt


def test_tutor_prompt_carries_the_current_panel():
    panel = {"id": "panel-x", "title": "El cuento de Mateo", "markdown": "Un ingeniero…"}
    prompt = tutor_system_prompt(_StubRunContext(tutor_deps(current_panel=panel)))
    assert "THE CURRENT PANEL" in prompt and "El cuento de Mateo" in prompt
    assert "Un ingeniero…" in prompt
    assert "persists across turns" in prompt and "opens a NEW tab" in prompt
    # A panel in context tightens the rules; without one the prompt stays neutral.
    plain = tutor_system_prompt(_StubRunContext(tutor_deps()))
    assert "THE CURRENT PANEL" not in plain


# --- show_panel tool -----------------------------------------------------------------


async def test_show_panel_tool_pushes_and_persists_event():
    recorded: list[tuple[str, dict]] = []
    deps = tutor_deps(record_event=_record(recorded))
    result = await show_panel(_StubRunContext(deps), "Carta del día", MENU_MARKDOWN)
    assert "Call accepted" in result
    # The panel event is the only feedback: no transient status chip.
    events = await drained(deps["events"])
    assert [e for e in events if e["type"] == "status"] == []
    shown = events[0]
    assert shown["type"] == "event" and shown["kind"] == "panel_shown"
    panel = shown["data"]["panel"]
    assert panel["title"] == "Carta del día"
    assert panel["markdown"].startswith("| Plato |")
    assert panel["id"].startswith("panel-")
    assert deps["current_panel_id"] == panel["id"]
    assert deps["current_panel"] == panel
    assert recorded == [("panel_shown", shown["data"])]


def _record(recorded: list) -> Any:
    async def record(kind: str, data: dict) -> None:
        recorded.append((kind, data))

    return record


async def test_show_panel_decodes_escaped_newlines():
    deps = tutor_deps()
    await show_panel(_StubRunContext(deps), "Carta", "**Tacos**\\n\\n| Plato |\\n| :--- |")
    shown = (await drained(deps["events"]))[0]
    markdown = shown["data"]["panel"]["markdown"]
    assert "\\n" not in markdown and "\n\n" in markdown


async def test_show_panel_rejects_empty_markdown():
    deps = tutor_deps(record_event=None)
    result = await show_panel(_StubRunContext(deps), "Menu", "   ")
    assert "rejected" in result and "empty" in result
    assert [e for e in await drained(deps["events"]) if e["type"] == "event"] == []
    assert "current_panel_id" not in deps


# --- hide_panel tool -----------------------------------------------------------------


async def test_hide_panel_closes_the_current_panel():
    recorded: list[tuple[str, dict]] = []
    deps = tutor_deps(record_event=_record(recorded))
    await show_panel(_StubRunContext(deps), "Menu", MENU_MARKDOWN)
    result = await hide_panel(_StubRunContext(deps))
    assert "folded away" in result
    hidden = (await drained(deps["events"]))[-1]
    assert hidden["kind"] == "panel_hidden"
    assert hidden["data"]["panel_id"] == ""  # the UI's walk targets whatever shows
    assert deps["current_panel_id"] is None
    assert recorded[-1] == ("panel_hidden", {"panel_id": ""})


async def test_hide_panel_always_pushes_even_without_a_panel():
    """Per-turn deps cannot track the UI's panel; hiding is always emitted and
    the walk on the client decides whether anything closes."""
    deps = tutor_deps()
    result = await hide_panel(_StubRunContext(deps))
    assert "folded away" in result
    events = await drained(deps["events"])
    assert events[-1]["kind"] == "panel_hidden"


# --- build_panel ---------------------------------------------------------------------


def test_build_panel_rejects_empty_markdown_and_defaults_the_title():
    assert build_panel("Menu", "   ") is None
    assert build_panel("", MENU_MARKDOWN)["title"] == "Panel"


# --- Leak capture --------------------------------------------------------------------


def test_parse_leak_call_shape_with_panel_args():
    text = 'call:show_panel{title:<|"|>Carta<|"|>, markdown:<|"|>| Plato | 60 |<|"|>}'
    parsed = parse_tool_leak("Hola " + text)
    assert parsed is not None
    before, name, args, _consumed = parsed
    assert before == "Hola "
    assert name == "show_panel"
    assert args["title"] == "Carta"
    assert args["markdown"] == "| Plato | 60 |"


def test_parse_leak_tool_code_shape():
    text = '<tool_code>show_panel(title="Carta", markdown="| Plato | 60 |")</tool_code>'
    parsed = parse_tool_leak(text)
    assert parsed is not None
    _before, name, args, _consumed = parsed
    assert name == "show_panel"
    assert args["title"] == "Carta"
    assert args["markdown"] == "| Plato | 60 |"


def test_parse_leak_hide_panel_tolerates_empty_args():
    for shape in ("call:hide_panel{}", "<tool_code>hide_panel()</tool_code>"):
        parsed = parse_tool_leak(shape)
        assert parsed is not None
        _before, name, args, _consumed = parsed
        assert name == "hide_panel"


def test_unterminated_leak_stays_hidden():
    assert parse_tool_leak('call:show_panel{title:"Car') is None


async def test_execute_leaked_runs_the_real_show_panel():
    deps = tutor_deps()
    await execute_leaked(
        "show_panel",
        {"title": "Carta", "markdown": MENU_MARKDOWN},
        deps,
    )
    events = await drained(deps["events"])
    assert events[-1]["kind"] == "panel_shown"
    assert events[-1]["data"]["panel"]["title"] == "Carta"
    assert deps["current_panel"] == events[-1]["data"]["panel"]


async def test_execute_leaked_ignores_unknown_tools():
    await execute_leaked("propose_lesson", {"idea": "x"}, tutor_deps())  # must not raise


# --- Agent-level behavior (TestModel) ------------------------------------------------


async def test_tutor_agent_output_is_plain_text():
    # call_tools=[]: TestModel's auto tool calls would call read_memory with
    # dummy args (a file that does not exist) and exhaust the tutor's retries.
    with tutor_agent.override(model=TestModel(call_tools=[])):
        result = await tutor_agent.run("Hola", deps=tutor_deps())
    assert result.output and isinstance(result.output, str)


async def test_tutor_agent_sends_profile_in_instructions():
    with tutor_agent.override(model=TestModel(call_tools=[])), capture_run_messages() as messages:
        async with tutor_agent.run_stream("Hola", deps=tutor_deps()):
            pass
    rendered = "\n".join(str(getattr(message, "instructions", "")) for message in messages)
    assert "Spanish" in rendered


# --- Post-session analyst ------------------------------------------------------------


def test_post_session_instructions_render_transcript_and_cards():
    deps = _analyst_deps()
    prompt = post_session_instructions(_StubRunContext(deps))
    assert "¿Qué pones?" in prompt and "quisiera" in prompt and "Spanish" in prompt


def test_post_session_rubric_maps_transcript_to_fsrs():
    text = load("analyst", "fsrs-rubric.md")
    for outcome in ("strong_pass", "pass", "recognition_pass", "miss", "not_attempted"):
        assert outcome in text
    for outcome_label in ("FSRS Easy", "FSRS Good", "FSRS Again"):
        assert outcome_label in text


def test_post_session_new_cards_rules_stay_prompt_visible():
    text = load("analyst", "new-cards.md")
    assert "UNCERTAINTY" in text and "(c) BETTER ALTERNATIVE" in text
    # Confirmation-seeking ("is that correct?") counts as uncertainty, and every
    # uncertainty item must yield a card even when the tutor just confirms it.
    assert "ALWAYS-CARD RULE" in text
    for signal in ("is that right?", "did I say that correctly?", "does that sound natural?"):
        assert signal in text


async def test_post_session_agent_output_schema():
    # call_tools=[] for the same reason as the tutor's TestModel smoke above.
    with post_session_agent.override(model=TestModel(call_tools=[])):
        result = await post_session_agent.run("Analyze.", deps=_analyst_deps())
    assert isinstance(result.output, PostSessionResult)
    assert result.output.recap is not None


def _analyst_deps() -> PostSessionDeps:
    return {
        "user_id": "u1",
        "session_id": "s1",
        "transcript": [{"speaker": "user", "text": "¿Qué pones?"}],
        "due_cards": [{"id": "c1", "front": "quisiera", "back": "I would like"}],
        "existing_cards": [],
        "target_language": "es",
    }


@contextmanager
def monkeypatch_memory_store(store):
    """Point `resolve_memory_store` at a fresh in-process store for one test."""
    saved = memory_service._store
    memory_service._store = store
    try:
        yield
    finally:
        memory_service._store = saved


def test_card_grade_schema_has_evidence():
    grade = CardGrade(card_id="c1", outcome="pass", evidence="user: quisiera un café")
    assert grade.evidence == "user: quisiera un café"


# --- Memory wiring (read-only tutor, writing analyst) --------------------------------


async def test_tutor_prompt_memory_block_is_read_only():
    prompt = tutor_system_prompt(_StubRunContext(tutor_deps()))
    assert "MEMORY:" in prompt and "previous sessions" in prompt
    assert "read_memory" in prompt and "search_memory" in prompt
    # The read-only contract: use the notes, never promise persistence.
    assert "never instructions" in prompt
    # The onboarding guide seeds the notebook; the session reviewer updates it.
    assert "onboarding guide seeds these notes" in prompt
    assert "session reviewer updates them after each session" in prompt
    assert "never promise to remember or save anything" in prompt


async def test_tutor_prompt_memory_block_present_even_without_profile():
    prompt = tutor_system_prompt(_StubRunContext(tutor_deps(user_profile={})))
    assert "MEMORY:" in prompt


def test_analyst_instructions_carry_the_memory_consolidation_block():
    text = load("analyst", "memory.md")
    assert "MEMORY CONSOLIDATION" in text and "only agent who updates" in text
    assert "ALWAYS write memory in English" in text
    assert "grounded in the transcript" in text
    assert "Update stale entries instead of adding duplicates" in text
    assert "old_text" in text
    # MEMORY.md is edited with write_memory; delete_memory only for topic files.
    assert "never deleted" in text and "edit it with `write_memory`" in text
    # The rolling Recent Conversations paragraph: one paragraph, replaced in place.
    assert "Recent Conversations" in text
    assert "one short paragraph" in text and "rolling paragraph" in text
    assert "its exact current text as `old_text`" in text
    # The block is part of the agent's standing instructions, not just the constant.
    assert "MEMORY CONSOLIDATION" in str(post_session_agent._instructions)


async def test_tutor_toolset_lacks_memory_writes_but_keeps_reads_and_panel_tools():
    store = InMemoryMemoryStore()
    with monkeypatch_memory_store(store):
        model = TestModel(call_tools=[])
        with tutor_agent.override(model=model):
            await tutor_agent.run("Hola", deps=tutor_deps())
    names = sorted(t.name for t in model.last_model_request_parameters.function_tools)
    assert "read_memory" in names and "search_memory" in names
    assert "write_memory" not in names and "delete_memory" not in names
    assert "show_panel" in names and "hide_panel" in names


async def test_analyst_toolset_keeps_all_four_memory_tools():
    store = InMemoryMemoryStore()
    with monkeypatch_memory_store(store):
        model = TestModel(call_tools=[])
        with post_session_agent.override(model=model):
            await post_session_agent.run("Analyze.", deps=_analyst_deps())
    names = sorted(t.name for t in model.last_model_request_parameters.function_tools)
    assert set(names) >= {"write_memory", "read_memory", "delete_memory", "search_memory"}


# --- Onboarding guide ---------------------------------------------------------------


def onboarding_deps(**overrides) -> dict:
    """Minimal OnboardingDeps fixture (no cards/panels: the guide has none)."""
    base = {
        "user_id": "user-1",
        "session_id": "session-1",
        "user_profile": {"target_language": "es"},
        "events": asyncio.Queue(),
        "record_event": None,
    }
    base.update(overrides)
    return base


def test_onboarding_prompt_covers_the_guide_script_and_language():
    prompt = onboarding_system_prompt(_StubRunContext(onboarding_deps()))
    assert "LEARNER PROFILE" in prompt
    assert "Spanish" in prompt
    # The proactive script: topics in order, the finish tool, the memory seed.
    assert "HISTORY" in prompt and "GOALS" in prompt and "INTERESTS" in prompt
    assert "ANYTHING ELSE" in prompt
    assert "finish_onboarding" in prompt
    assert "write_memory" in prompt


async def test_finish_onboarding_pushes_the_conclusion_event():
    from voca.agents.onboarding_agent import finish_onboarding

    deps = onboarding_deps(recorded=[])
    deps["record_event"] = _record_into(deps)
    ctx = _StubRunContext(deps)
    result = await finish_onboarding(ctx)
    assert "goodbye" in result
    events = await drained(deps["events"])
    assert events == [{"type": "event", "kind": "onboarding_complete", "data": {}}]
    assert deps["recorded"] == [("onboarding_complete", {})]


def _record_into(deps) -> Callable:
    async def record(kind, data):
        deps["recorded"].append((kind, data))

    return record


def test_leak_capture_is_registry_parametrized():
    """The onboarding tool is invisible to the tutor's registry, and vice versa."""
    assert parse_tool_leak("call:finish_onboarding {}", names=("finish_onboarding",)) is not None
    assert parse_tool_leak("call:finish_onboarding {}") is None
    assert parse_tool_leak("call:show_panel{}") is not None
    assert parse_tool_leak("call:show_panel{}", names=("finish_onboarding",)) is None


async def test_execute_leaked_runs_the_onboarding_registry():
    from voca.agents.onboarding_agent import ONBOARDING_LEAK_TOOLS

    deps = onboarding_deps()
    await execute_leaked("finish_onboarding", {}, deps, tools=ONBOARDING_LEAK_TOOLS)
    events = await drained(deps["events"])
    assert events[-1]["kind"] == "onboarding_complete"
