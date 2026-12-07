"""Cards + card_reviews access: the FSRS state rows and the graded-review log."""

from datetime import UTC, datetime
from typing import Any

from voca.db.async_ import run_db
from voca.db.client import get_client
from voca.services.srs import VOCA_RATING_MAP, new_card_state, next_review, review_card_state


def _cards_query():
    return get_client().table("cards")


async def insert_cards(rows: list[dict[str, Any]]) -> None:
    """Append card rows (rows are built — and backstopped/deduped — by the caller)."""
    await run_db(_cards_query().insert(rows))


async def fetch_due_cards(user_id: str, language: str | None = None) -> list[dict[str, Any]]:
    """Cards due now (overdue or brand-new), optionally scoped to one language."""
    now = datetime.now(UTC).isoformat()
    query = _cards_query().select("*").eq("user_id", user_id)
    if language:
        query = query.eq("language", language)
    res = await run_db(query.or_(f"next_review.lte.{now},next_review.is.null"))
    return res.data or []


async def fetch_recent_cards(
    user_id: str, language: str | None = None, limit: int = 300
) -> list[dict[str, Any]]:
    """The user's most recent cards for `language`, front/back only (read-only select)."""
    query = _cards_query().select("front, back").eq("user_id", user_id)
    if language:
        query = query.eq("language", language)
    res = await run_db(query.order("created_at", desc=True).limit(limit))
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

    Non-atomic by design (see the package docstring in `voca.db.__init__`):
    select → update → insert, each autocommitted; a crash between the card
    update and the log insert leaves the schedule advanced with no log row.
    """
    rating = VOCA_RATING_MAP.get(outcome)
    if rating is None:  # not_attempted or an unknown outcome label
        return
    res = await run_db(
        _cards_query().select("fsrs_data").eq("id", card_id).eq("user_id", user_id).maybe_single()
    )
    if not res.data:
        return

    now = when or datetime.now(UTC).isoformat()
    current_state = res.data.get("fsrs_data") or new_card_state()
    new_state, review_log = review_card_state(current_state, rating)
    await run_db(
        _cards_query()
        .update(
            {
                "fsrs_data": new_state,
                "next_review": next_review(new_state).isoformat(),
                "last_review": now,
            }
        )
        .eq("id", card_id)
    )
    # Append the graded review to the log so progress metrics (positive recalls,
    # review activity over time) exist; fsrs_data keeps no counts. `session_id`
    # lets recaps show this session's per-card results.
    await run_db(
        get_client()
        .table("card_reviews")
        .insert(
            {
                "card_id": card_id,
                "user_id": user_id,
                "session_id": session_id,
                "language": language,
                **review_log,
            }
        )
    )
