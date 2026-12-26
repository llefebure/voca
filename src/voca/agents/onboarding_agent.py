"""The onboarding guide: the one-time, proactive first conversation.

After the post-signup language pick, the learner's first chat runs against this
agent instead of the tutor. It steers a short, guided conversation over
goals → interests (level is observed along the way) and seeds the shared
per-learner memory notebook with what it learns — the same store the tutor
reads every turn and the session analyst consolidates after sessions.

Unlike the tutor, the onboarding agent has write access to memory (it is the
seeding step) and no canvas tools. It concludes with `finish_onboarding`; the
backend turns that tool's `onboarding_complete` event into the state transition
(stamp `profiles.onboarded_at`, complete the session) and the UI hands the
learner to the normal tutor.
"""

from asyncio import Queue
from collections.abc import Awaitable, Callable
from typing import TypedDict

from pydantic_ai import Agent, RunContext
from pydantic_ai_harness import Memory

from voca.prompts import load
from voca.services.languages import language_name
from voca.services.llm import voca_model
from voca.services.memory import resolve_memory_store, tutor_memory_namespace


class OnboardingDeps(TypedDict):
    """Same core shape as the tutor's (shared pump + namespace resolvers) —
    minus the panel/card data the onboarding agent never uses."""

    user_id: str
    session_id: str
    user_profile: dict
    # SSE side-channel: the finish tool pushes onboarding_complete; /chat drains it.
    events: Queue
    # main.py-provided persistence (the closure also intercepts the conclusion).
    record_event: Callable[[str, dict], Awaitable[None]]


# Memory capability, FULL read/write: seeding the notebook is this agent's job.
# Same namespace resolver as the tutor — the learner's own scope
# ({user_id}/{language}/main/…); the model can never address another learner's.
ONBOARDING_MEMORY = Memory(store_resolver=resolve_memory_store, namespace=tutor_memory_namespace)

onboarding_agent = Agent(
    model=voca_model,
    # Distinct from the tutor even though both stream through tutor_frames.
    name="voca-onboarding",
    deps_type=OnboardingDeps,
    capabilities=[ONBOARDING_MEMORY],
    tools=[],
    # Streamed tool args occasionally arrive mangled (tutor.py documents the
    # shapes); retries recover most of them.
    retries=3,
)


@onboarding_agent.instructions
def onboarding_system_prompt(ctx: RunContext[OnboardingDeps]) -> str:
    """Static guide script from src/voca/prompts/onboarding/*.md, plus the
    labeled learner-profile data block (target language only — everything else
    is what this conversation is about)."""
    profile = ctx.deps.get("user_profile", {})
    language = language_name(profile.get("target_language"))
    return "\n\n".join(
        [load("onboarding", "onboarding.md"), f"LEARNER PROFILE:\nTarget language: {language}"]
    )


@onboarding_agent.tool
async def finish_onboarding(ctx: RunContext[OnboardingDeps]) -> str:
    """End the onboarding conversation.

    Call (exactly once) after goals and interests are written to memory. It
    concludes onboarding server-side; follow it with a short goodbye message.
    """
    deps = ctx.deps
    await deps["events"].put({"type": "event", "kind": "onboarding_complete", "data": {}})
    record_event = deps.get("record_event")
    if record_event is not None:
        await record_event("onboarding_complete", {})
    return (
        "(Call accepted: onboarding is complete and the learner's handover is "
        "running. Finish with a short warm goodbye — the real tutor takes over.)"
    )


# Streaming-leak capture registration (see tutor_agent.py for the pump): a
# zero-argument tool is a far less likely leaker than the panel calls, but the
# same protection costs one line.
ONBOARDING_TOOL_NAMES: tuple[str, ...] = ("finish_onboarding",)
ONBOARDING_LEAK_TOOLS = {"finish_onboarding": finish_onboarding}


def onboarding_greeting(language: str | None) -> str:
    """The conversation's opening line, written into the transcript at session
    creation (the learner sees and hears it before saying anything)."""
    return (
        "Let's get to know your goals and interests. "
        f"Why are you learning {language_name(language)}?"
    )
