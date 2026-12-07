"""Sessions-table access: the lesson rows learners own and end."""

from typing import Any

from fastapi import HTTPException
from postgrest.exceptions import APIError

from voca.db.async_ import run_db
from voca.db.client import get_client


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
