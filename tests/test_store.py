"""The real store's query building, offline (no pool needed to BUILD a query).

The conftest fake passes `or_()` through, so these parser tests guard the
real PostgREST-token grammar the live endpoints use — the exact path the
offline suite cannot otherwise exercise.
"""

from datetime import UTC, datetime

import pytest

from voca.services.store import TableQuery


def due_cards_query() -> TableQuery:
    """The exact builder chain `fetch_due_cards` runs."""
    now = datetime.now(UTC).isoformat()
    return TableQuery("cards").select("*").eq("user_id", "user-1").or_(
        f"next_review.lte.{now},next_review.is.null"
    )


def test_or_parses_the_due_cards_expression():
    query = due_cards_query()
    # The ISO timestamp (with fractional-seconds dots) survives the parse.
    assert query._due_before is not None
    assert query._due_before.tzinfo is UTC
    assert query._eq == {"user_id": "user-1"}


def test_or_tolerates_fractional_seconds_in_the_timestamp():
    query = TableQuery("cards").or_("next_review.lte.2026-12-07T22:53:52.489123+00:00,next_review.is.null")
    assert query._due_before == datetime(2026, 12, 7, 22, 53, 52, 489123, tzinfo=UTC)


def test_or_rejects_unsupported_tokens():
    with pytest.raises(ValueError, match="unsupported or_ token"):
        TableQuery("cards").or_("front.eq.hello,next_review.is.null")
    with pytest.raises(ValueError, match="unsupported or_ token"):
        TableQuery("cards").or_("next_review.gte.tomorrow")
    with pytest.raises(ValueError, match="unsupported or_ token"):
        TableQuery("cards").or_("next_review.is.notnull")


def test_due_where_binds_the_timestamp_and_filters():
    """The assembled SQL carries an `IS NULL` arm and bound ISO timestamps."""
    query = due_cards_query()
    sql = query._sql()
    assert "next_review IS NULL" in sql
    assert "next_review <= $" in sql
    assert "user_id = $" in sql
