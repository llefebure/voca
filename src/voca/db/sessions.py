"""Sessions-table access: the lesson rows learners own and end."""

from typing import Any

from fastapi import HTTPException
from postgrest.exceptions import APIError

from voca.db.async_ import run_db
from voca.db.client import get_client


def _session_query():
    return get_client().table("sessions")


async def list_user_sessions(
    user_id: str, language: str | None, limit: int, offset: int
) -> tuple[list[dict[str, Any]], int]:
    """A paged slice of the user's sessions, newest first, plus the full count."""
    query = _session_query().select("*", count="exact").eq("user_id", user_id)
    if language:
        query = query.eq("language", language)
    res = await run_db(query.order("created_at", desc=True).range(offset, offset + limit - 1))
    return res.data or [], res.count or 0


async def insert_session(user_id: str, language: str, kind: str) -> dict[str, Any] | None:
    """Create an active session row; its inserted row (DB fill-ins included), or None."""
    res = await run_db(
        _session_query().insert(
            {"user_id": user_id, "status": "active", "language": language, "kind": kind}
        )
    )
    rows = res.data or []
    return rows[0] if rows else None


async def find_open_onboarding_session(user_id: str) -> dict[str, Any] | None:
    """The user's newest open guided-onboarding session, or None."""
    res = await run_db(
        _session_query()
        .select("*")
        .eq("user_id", user_id)
        .eq("kind", "onboarding")
        .eq("status", "active")
        .order("created_at", desc=True)
        .limit(1)
    )
    rows = res.data or []
    return rows[0] if rows else None


async def mark_session_completed(session_id: str, when: str) -> None:
    """Close the session: `status=completed` stamped with the end time.

    The point of no return for /sessions/end — once flipped, the endpoint's
    active-session guard refuses a re-run (see the db package docstring).
    """
    await run_db(
        _session_query().update({"status": "completed", "end_time": when}).eq("id", session_id)
    )


async def save_session_recap(session_id: str, recap: dict[str, Any]) -> None:
    """Persist the analyst's recap on the (already completed) session row."""
    await run_db(_session_query().update({"recap": recap}).eq("id", session_id))


async def get_owned_session(session_id: str, user_id: str) -> dict[str, Any]:
    """A session row the user owns, raising 404 otherwise."""
    try:
        res = await run_db(
            get_client()
            .table("sessions")
            .select("*")
            .eq("id", session_id)
            .eq("user_id", user_id)
            .single()
        )
    except APIError:
        raise HTTPException(status_code=404, detail="Session not found") from None
    if not res.data:
        raise HTTPException(status_code=404, detail="Session not found")
    return res.data
