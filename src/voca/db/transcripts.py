"""Transcripts-table access: the per-session chat turns + panel event rows."""

from typing import Any

from voca.db import engine


async def insert_transcript(
    session_id: str, speaker: str, text: str, payload: dict[str, Any] | None = None
) -> None:
    row: dict[str, Any] = {"session_id": session_id, "speaker": speaker, "text": text}
    if payload is not None:
        row["payload"] = payload
    await engine.table("transcripts").insert(row).execute()


async def fetch_session_transcript(session_id: str) -> list[dict[str, Any]]:
    """A session's chat turns (plus payload-bearing event rows) oldest first.

    Chat turns stay `speaker`/`text`; system event rows keep their `payload`
    so restore can replay them.
    """
    res = await (
        engine.table("transcripts")
        .select("speaker, text, payload")
        .eq("session_id", session_id)
        .order("created_at")
        .execute()
    )
    return res.data or []


async def fetch_current_panel(session_id: str) -> dict[str, Any] | None:
    """The panel currently on the learner's screen, from the transcript's panel
    events (last `panel_shown`, minus superseding `panel_hidden`).

    This is the same walk the UI performs over the persisted payloads; the
    backend replays it so the tutor's prompt can carry the panel content and
    stop re-showing panels that are already visible.
    """
    res = await (
        engine.table("transcripts")
        .select("payload")
        .eq("session_id", session_id)
        .order("created_at")
        .execute()
    )
    current: dict[str, Any] | None = None
    for row in res.data or []:
        payload = row.get("payload") or {}
        if not payload:
            continue
        kind = payload.get("kind")
        if kind == "panel_shown":
            panel = (payload.get("data") or {}).get("panel")
            if isinstance(panel, dict) and panel.get("markdown"):
                current = panel
        elif kind == "panel_hidden" and current is not None:
            hidden_id = payload.get("data", {}).get("panel_id") or ""
            if not hidden_id or hidden_id == current.get("id"):
                current = None
    return current
