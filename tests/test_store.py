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


def test_profile_completion_stamps_bind_datetime_not_iso_strings():
    """`complete_onboarding` writes profiles.onboarded_at (timestamptz) as an
    ISO string — the type map must encode it, or asyncpg 500s /sessions/end
    (the type map missed `profiles` entirely; found by the handoff e2e)."""
    query = (
        TableQuery("profiles")
        .update({"onboarded_at": "2026-12-09T14:59:00.588530+00:00", "target_language": "es"})
        .eq("id", "user-1")
    )
    query._sql()
    assert len(query._params) == 3  # two SET values + the id filter
    onboarded_at, target_language = query._params[: 2]
    assert isinstance(onboarded_at, datetime)
    assert onboarded_at.tzinfo is not None
    assert onboarded_at == datetime(2026, 12, 9, 14, 59, 0, 588530, tzinfo=UTC)
    assert target_language == "es"
