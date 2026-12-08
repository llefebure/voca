"""Cards + card_reviews access: the FSRS state rows and the graded-review log."""

from datetime import UTC, datetime
from typing import Any

from voca.db import engine
from voca.services.srs import VOCA_RATING_MAP, new_card_state, next_review, review_card_state


async def insert_cards(rows: list[dict[str, Any]]) -> None:
    """Append card rows (rows are built — and backstopped/deduped — by the caller)."""
    await engine.table("cards").insert(rows).execute()


async def fetch_due_cards(user_id: str, language: str | None = None) -> list[dict[str, Any]]:
    """Cards due now (overdue or brand-new), optionally scoped to one language."""
    now = datetime.now(UTC).isoformat()
    query = engine.table("cards").select("*").eq("user_id", user_id)
    if language:
        query = query.eq("language", language)
    res = await query.or_(f"next_review.lte.{now},next_review.is.null").execute()
    return res.data or []


async def fetch_recent_cards(
    user_id: str, language: str | None = None, limit: int = 300
) -> list[dict[str, Any]]:
    """The user's most recent cards for `language`, front/back only (read-only select)."""
    query = engine.table("cards").select("front, back").eq("user_id", user_id)
    if language:
        query = query.eq("language", language)
    res = await query.order("created_at", desc=True).limit(limit).execute()
    return res.data or []


async def apply_fsrs_review(
    card_id: str,
    user_id: str,
    session_id: str,
    language: str | None,
    outcome: str,
    when: str | None = None,
) -> None:
    """Record one card review: update FSRS state and append a `card_reviews` row.

    Non-atomic by design (see `src/voca/db/AGENTS.md`):
    select → update → insert, each autocommitted; a crash between the card
    update and the log insert leaves the schedule advanced with no log row.
    """
    rating = VOCA_RATING_MAP.get(outcome)
    if rating is None:  # not_attempted or an unknown outcome label
        return
    res = await (
        engine.table("cards").select("fsrs_data").eq("id", card_id).eq("user_id", user_id).maybe_single().execute()
    )
    if not res.data:
        return

    now = when or datetime.now(UTC).isoformat()
    current_state = res.data.get("fsrs_data") or new_card_state()
    new_state, review_log = review_card_state(current_state, rating)
    await (
        engine.table("cards")
        .update(
            {
                "fsrs_data": new_state,
                "next_review": next_review(new_state).isoformat(),
                "last_review": now,
            }
        )
        .eq("id", card_id)
        .execute()
    )
    # Append the graded review to the log so progress metrics (positive recalls,
    # review activity over time) exist; fsrs_data keeps no counts. `session_id`
    # lets recaps show this session's per-card results.
    await engine.table("card_reviews").insert(
        {
            "card_id": card_id,
            "user_id": user_id,
            "session_id": session_id,
            "language": language,
            **review_log,
        }
    ).execute()
