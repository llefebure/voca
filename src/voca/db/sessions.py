"""Sessions-table access: the lesson rows learners own and end."""

from typing import Any

from fastapi import HTTPException

from voca.db import engine
from voca.services.store import SingleRowError


async def list_user_sessions(
    user_id: str, language: str | None, limit: int, offset: int
) -> tuple[list[dict[str, Any]], int]:
    """A paged slice of the user's sessions, newest first, plus the full count."""
    query = engine.table("sessions").select("*", count="exact").eq("user_id", user_id)
    if language:
        query = query.eq("language", language)
    res = await query.order("created_at", desc=True).range(offset, offset + limit - 1).execute()
    return res.data or [], res.count or 0


async def insert_session(user_id: str, language: str, kind: str) -> dict[str, Any] | None:
    """Create an active session row; its inserted row (DB fill-ins included), or None."""
    res = await engine.table("sessions").insert(
        {"user_id": user_id, "status": "active", "language": language, "kind": kind}
    ).execute()
    rows = res.data or []
    return rows[0] if rows else None


async def find_open_onboarding_session(user_id: str) -> dict[str, Any] | None:
    """The user's newest open guided-onboarding session, or None."""
    res = await (
        engine.table("sessions")
        .select("*")
        .eq("user_id", user_id)
        .eq("kind", "onboarding")
        .eq("status", "active")
        .order("created_at", desc=True)
        .limit(1)
        .execute()
    )
    rows = res.data or []
    return rows[0] if rows else None


async def mark_session_completed(session_id: str, when: str) -> None:
    """Close the session: `status=completed` stamped with the end time.

    The point of no return for /sessions/end — once flipped, the endpoint's
    active-session guard refuses a re-run (see the db package's AGENTS.md).
    """
    await (
        engine.table("sessions").update({"status": "completed", "end_time": when}).eq("id", session_id).execute()
    )


async def save_session_recap(session_id: str, recap: dict[str, Any]) -> None:
    """Persist the analyst's recap on the (already completed) session row."""
    await engine.table("sessions").update({"recap": recap}).eq("id", session_id).execute()


async def get_owned_session(session_id: str, user_id: str) -> dict[str, Any]:
    """A session row the user owns, raising 404 otherwise."""
    try:
        res = await (
            engine.table("sessions").select("*").eq("id", session_id).eq("user_id", user_id).single().execute()
        )
    except SingleRowError:
        raise HTTPException(status_code=404, detail="Session not found") from None
    if not res.data:
        raise HTTPException(status_code=404, detail="Session not found")
    return res.data
