"""user_languages-table access: per-language practice stamps and onboarding state.

Also carries `complete_onboarding`, the one cross-table flow owned here: it
stamps per-language onboarding (`user_languages.onboarded_at`) and is the flow
the per-language picker is driven by.
"""

from datetime import UTC, datetime

from voca.db.async_ import run_db
from voca.db.client import get_client
from voca.db.sessions import mark_session_completed


def _language_query():
    return get_client().table("user_languages")


async def stamp_last_practiced(user_id: str, language: str, when: str) -> None:
    """Stamp "latest practiced" on the language row (drives the picker ordering)."""
    await run_db(
        _language_query().upsert(
            {"user_id": user_id, "language": language, "last_practiced_at": when}
        )
    )


async def is_language_onboarded(user_id: str, language: str) -> bool:
    """Whether the language row already carries an `onboarded_at` stamp."""
    res = await run_db(
        _language_query().select("onboarded_at").eq("user_id", user_id).eq("language", language)
    )
    return any((row or {}).get("onboarded_at") for row in res.data or [])


async def complete_onboarding(user_id: str, session_id: str, language: str) -> None:
    """Stamp per-language onboarding, switch the pointer, close the session.

    Called by the onboarding agent's `finish_onboarding` tool (via the record
    event closure) and by /sessions/end when the learner bailed early — both
    finalize onboarding, whichever ran first. Idempotent: all three writes are
    full-value updates/upserts keyed by stable ids, so replaying the flow
    converges to the same state.

    The pointer moves HERE, at completion — never at the pick — so an abandoned
    pick can never strand the user on a language they never finished onboarding
    (see plans/per-language-onboarding.md).

    Writes (profiles → user_languages → sessions) autocommit one by one; the
    ordering and failure modes are the documented contract in `src/voca/db/AGENTS.md`.
    """
    now = datetime.now(UTC).isoformat()
    await run_db(
        get_client()
        .table("profiles")
        .update({"onboarded_at": now, "target_language": language})
        .eq("id", user_id)
    )
    await run_db(
        get_client()
        .table("user_languages")
        .upsert({"user_id": user_id, "language": language, "onboarded_at": now})
    )
    await mark_session_completed(session_id, now)
