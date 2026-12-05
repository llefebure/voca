from typing import NotRequired, TypedDict

from pydantic import BaseModel, Field
from pydantic_ai import Agent, RunContext
from pydantic_ai_harness import Memory

from voca.prompts import load
from voca.services.languages import language_name
from voca.services.llm import voca_model
from voca.services.memory import analyst_memory_namespace, resolve_memory_store

# The analyst's static instructions: the one-sentence identity and the short
# RECAP/PROFILE sections live here; the substantial multi-line rule blocks (new
# cards, FSRS rubric, memory policy, with their numbered section labels) live as
# markdown under src/voca/prompts/analyst/ — tests assert those stay
# prompt-visible via voca.prompts.load. One-line headers and single sentences
# are not worth files.
_STATIC_INSTRUCTIONS = (
    "You are a language learning analyst. Your job is to review a conversation transcript "
    "between a language tutor and a learner and map it onto the learner's FSRS card "
    "statuses, plus extract valuable learning material.\n\n"
    + load("analyst", "new-cards.md")
    + "\n"
    + load("analyst", "fsrs-rubric.md")
    + "\n"
    "3. RECAP: Write an encouraging and concise recap of the session — what was talked "
    "about, what the learner handled well and what needed help. Do not invent metrics "
    "like minutes spoken. Return the recap as the structured object the schema defines "
    "(positives, key_corrections, next_time_preview), never as a plain string.\n"
    "4. PROFILE: Suggest updates to the user's profile based on evidence in the transcript "
    "(e.g., newly mentioned interests, improved fluency). Leave fields you have no "
    "evidence for unset.\n" + load("analyst", "memory.md") + "\n"
)


# Response structure for the post-session agent
class CardCandidate(BaseModel):
    type: str = Field(description="Card type: 'word', 'phrase', 'correction', or 'grammar'")
    front: str = Field(description="The target (meaning, situation, or error)")
    back: str = Field(description="The correct word/phrase/pattern")
    source_sentence: str = Field(description="The original sentence from the transcript")
    reason: str = Field(description="Why this was selected as a card")


class SessionRecap(BaseModel):
    positives: list[str] = Field(description="Things the learner did well")
    key_corrections: list[str] = Field(description="Key corrections to remember")
    next_time_preview: str = Field(description="One-line preview of the next session")


class CardGrade(BaseModel):
    card_id: str
    outcome: str = Field(
        description=(
            "Outcome from the FSRS rubric: 'strong_pass', 'pass', 'recognition_pass', "
            "'miss', or 'not_attempted'"
        )
    )
    evidence: str = Field(description="The transcript line that justifies the outcome")


class ProfileUpdates(BaseModel):
    """Profile fields worth writing back; unset fields are not persisted."""

    goals: str | None = Field(default=None, description="Updated goals, if evident")
    interests: str | None = Field(default=None, description="Interests newly evident this session")
    level: str | None = Field(default=None, description="Updated level estimate (A1-C2)")


class PostSessionResult(BaseModel):
    new_cards: list[CardCandidate]
    reviewed_cards: list[CardGrade]
    recap: SessionRecap
    profile_updates: ProfileUpdates


class PostSessionDeps(TypedDict):
    user_id: str
    session_id: str
    transcript: list[dict]
    # Compact card rows: {"id", "front", "back"} — no FSRS state or other columns.
    due_cards: NotRequired[list[dict]]
    # Recent card front/back pairs (no FSRS state): new cards must not duplicate them.
    existing_cards: NotRequired[list[dict]]
    target_language: NotRequired[str | None]


post_session_agent = Agent(
    model=voca_model,
    deps_type=PostSessionDeps,
    output_type=PostSessionResult,
    # See the planner: extra output retries for the rare schema slip.
    retries=3,
    instructions=_STATIC_INSTRUCTIONS,
    capabilities=[
        Memory(store_resolver=resolve_memory_store, namespace=analyst_memory_namespace),
    ],
)


@post_session_agent.instructions
def post_session_instructions(ctx: RunContext[PostSessionDeps]) -> str:
    language = language_name(ctx.deps.get("target_language"))
    transcript_text = "\n".join(f"{m['speaker']}: {m['text']}" for m in ctx.deps["transcript"])
    due_cards_text = "\n".join(
        f"- [{c.get('id')}] {c.get('front', '')}: {c.get('back', '')}"
        for c in ctx.deps.get("due_cards", [])
    )
    existing_cards_text = "\n".join(
        f"- {c.get('front', '')}: {c.get('back', '')}" for c in ctx.deps.get("existing_cards", [])
    )
    return (
        f"TARGET LANGUAGE: {language}\n\n"
        f"SESSION TRANSCRIPT:\n{transcript_text}\n\n"
        f"DUE CARDS TO EVALUATE (grade every one by ID with the FSRS rubric):\n{due_cards_text}\n\n"
        f"EXISTING CARDS (the learner already has these — never create a card whose front "
        f"or back matches any of them):\n{existing_cards_text}"
    )
