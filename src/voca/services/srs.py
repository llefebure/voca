"""Spaced-repetition scheduling on top of the `fsrs` package.

Card state is stored per row as a JSON object in `cards.fsrs_data`;
`next_review` is its materialized due date.
"""

import json
from datetime import UTC, datetime
from typing import Any

from fsrs import Card, Rating, Scheduler

# Map Voca's inferred outcomes to FSRS ratings:
# - strong_pass: effortless, correct recall -> Easy
# - pass: recall (possibly with effort) -> Good
# - recognition_pass: could understand it, not produce it -> Easy
# - miss: forgot or wrong -> Again
VOCA_RATING_MAP = {
    "strong_pass": Rating.Easy,
    "pass": Rating.Good,
    "recognition_pass": Rating.Easy,
    "miss": Rating.Again,
}


def new_card_state() -> dict[str, Any]:
    """Initial FSRS card state as an object (fsrs `Card.to_dict()`).

    `cards.fsrs_data` is a JSONB column checked to hold an object
    (`cards_fsrs_data_check`), so callers pass dicts straight to the
    Supabase client — never `json.dumps` text, which PostgREST would
    double-encode into a string value.
    """
    return Card().to_dict()


def parse_card_state(state: dict[str, Any] | str) -> Card:
    """Parse a stored card state; a malformed row falls back to a fresh card.

    Accepts the dict the Supabase API returns for an object JSONB column as
    well as JSON text (rows written before the object-shaped fix, or seeded/
    imported partial JSON missing `card_id`, which the fsrs package requires);
    a bad row must never break the review path — the card just reschedules as
    if new.
    """
    try:
        data = json.loads(state) if isinstance(state, str) else state
        return Card.from_dict(data)
    except Exception:  # noqa: BLE001 - fallback scheduling beats a hard failure
        return Card()


def review_card_state(
    state: dict[str, Any] | str, rating: Rating, when: datetime | None = None
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Apply a review rating to a card; return the updated FSRS state JSON and log.

    The log carries the FSRS rating as an int (1=Again 2=Hard 3=Good 4=Easy) and
    the review timestamp, ready for a `card_reviews` row.
    """
    card = parse_card_state(state)
    at = when or datetime.now(UTC)
    updated_card, review_log = Scheduler().review_card(card, rating, at)
    return (
        updated_card.to_dict(),
        {"rating": int(rating), "reviewed_at": review_log.review_datetime.isoformat()},
    )


def next_review(state: dict[str, Any] | str) -> datetime:
    """The due date of the card with this FSRS state."""
    return parse_card_state(state).due
