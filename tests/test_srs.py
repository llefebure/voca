"""FSRS scheduling wrapper tests (`voca.services.srs`)."""

import json
from datetime import UTC, datetime

from fsrs import Rating

from voca.services.srs import (
    VOCA_RATING_MAP,
    new_card_state,
    next_review,
    review_card_state,
)


def test_new_card_state_is_an_fsrs_object():
    """fsrs_data is object-checked in the DB (`cards_fsrs_data_check`)."""
    state = new_card_state()
    assert isinstance(state, dict)
    assert "due" in state
    # A brand-new card is due immediately (within a few seconds of creation).
    due = next_review(new_card_state())
    assert abs((datetime.now(UTC) - due).total_seconds()) < 60


def test_voca_rating_map_covers_all_outcomes():
    assert set(VOCA_RATING_MAP) == {"strong_pass", "pass", "recognition_pass", "miss"}
    assert VOCA_RATING_MAP["miss"] == Rating.Again
    assert VOCA_RATING_MAP["pass"] == Rating.Good
    assert VOCA_RATING_MAP["strong_pass"] == Rating.Easy
    assert VOCA_RATING_MAP["recognition_pass"] == Rating.Easy


def test_review_card_state_returns_the_log():
    """The log exposes the FSRS rating as an int plus the review timestamp."""
    state = new_card_state()
    review_time = datetime(2024, 1, 1, 12, 0, tzinfo=UTC)
    new_state, review_log = review_card_state(state, Rating.Good, review_time)

    assert review_log["rating"] == 3  # FSRS: 1=Again 2=Hard 3=Good 4=Easy
    assert review_log["reviewed_at"] == review_time.isoformat()
    # The returned state is the same as the state-only helper produces.
    assert new_state["last_review"] == review_time.isoformat()
    # ... and it is an object, as cards.fsrs_data requires.
    assert isinstance(new_state, dict)


def test_review_accepts_object_or_legacy_json_text():
    """Fresh writes store objects; rows written as JSON text still review."""
    review_time = datetime(2024, 1, 1, 12, 0, tzinfo=UTC)
    legacy = json.dumps(new_card_state())  # pre-object-fix writer
    for state in (new_card_state(), legacy):
        new_state, log = review_card_state(state, Rating.Good, review_time)
        assert new_state["due"]
        assert log["rating"] == 3


def test_malformed_state_falls_back_to_a_fresh_card():
    """Seeded/partial fsrs_data must never break the review path."""
    partial = json.dumps({"state": 1, "step": 0})  # missing card_id etc.
    new_state, log = review_card_state(partial, Rating.Good)
    assert log["rating"] == 3
    # The recovered state is a valid FSRS card and is schedulable.
    assert next_review(new_state) is not None
