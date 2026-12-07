"""Profiles-table access: the learner's identity row and language pointer."""

from typing import Any

from voca.db.async_ import run_db
from voca.db.client import get_client
from voca.services.languages import DEFAULT_LANGUAGE


async def fetch_profile_by(user_id: str) -> dict[str, Any]:
    """The user's profile row, or {} when it does not exist yet."""
    res = await run_db(get_client().table("profiles").select("*").eq("id", user_id).maybe_single())
    return res.data or {}


async def fetch_effective_profile(user_id: str, language: str | None) -> dict[str, Any]:
    """The user's profile as agent `user_profile` deps.

    `target_language` is pinned to `language` (None falls back to the profile's active
    language) so agents always speak of the session's language, not wherever the profile
    happens to point. Learner details (interests, approximate level, aims) are not stored
    here — they are inferred from the conversation itself via the agents' memory notebook.
    """
    profile = await fetch_profile_by(user_id)
    effective_language = language or profile.get("target_language") or DEFAULT_LANGUAGE
    return {**profile, "target_language": effective_language}


async def set_target_language(user_id: str, language: str) -> None:
    """Point the profile at `language` — what the user lands on at next login.

    The pointer only moves on purpose: at practice start and (never before)
    at onboarding completion.
    """
    await run_db(
        get_client().table("profiles").update({"target_language": language}).eq("id", user_id)
    )
