"""Endpoint tests for /sessions/* and /translate — fully offline."""

import httpx
import jwt
import pytest
from fsrs import Rating

from voca import main as voca_main
from voca.agents.post_session_agent import (
    CardCandidate,
    CardGrade,
    PostSessionResult,
    SessionRecap,
)
from voca.db.cards import fetch_due_cards
from voca.db.profiles import fetch_effective_profile
from voca.services.auth import TransientAuthError
from voca.services.languages import DEFAULT_LANGUAGE
from voca.services.srs import new_card_state

AUTH = {"Authorization": "Bearer valid-token"}


def active() -> dict:
    return {"id": "sess-1", "user_id": "user-1", "status": "active", "language": "es"}


AUTH = {"Authorization": "Bearer valid-token"}


@pytest.fixture
async def client():
    transport = httpx.ASGITransport(app=voca_main.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as async_client:
        yield async_client


@pytest.fixture
def analyst_result() -> PostSessionResult:
    return PostSessionResult(
        new_cards=[
            CardCandidate(
                type="phrase",
                front="I am exhausted",
                back="estoy agotado",
                source_sentence="estoy muy agotado",
                reason="learner asked for it",
            )
        ],
        reviewed_cards=[CardGrade(card_id="card-1", outcome="pass", evidence="lo usó")],
        recap=SessionRecap(
            positives=["good vocabulary"],
            key_corrections=["ser vs estar"],
            next_time_preview="restaurant role play",
        ),
    )


@pytest.mark.asyncio
async def test_start_session_creates_active_session(client, fake_store):
    fake_store.results[("profiles", "select")] = [
        {"id": "user-1", "target_language": "es", "onboarded_at": "2026-03-01T10:00:00Z"}
    ]
    response = await client.post("/sessions/start", headers=AUTH)
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "active"
    assert body["kind"] == "tutor"
    assert body["greeting"] is None

    inserted = fake_store.inserted_rows("sessions")
    assert inserted == [
        {"user_id": "user-1", "status": "active", "language": "es", "kind": "tutor"}
    ]
    # Practice stamps "latest practiced": user_languages row + profile pointer.
    upserts = fake_store.upserted_rows("user_languages")
    assert len(upserts) == 1
    assert upserts[0]["user_id"] == "user-1"
    assert upserts[0]["language"] == "es"
    assert upserts[0]["last_practiced_at"]
    assert fake_store.updated_rows("profiles") == [
        {"values": {"target_language": "es"}, "filters": {"id": "user-1"}}
    ]
    # A tutor session writes no opening transcript line.
    assert fake_store.inserted_rows("transcripts") == []


@pytest.mark.asyncio
async def test_start_session_covers_still_onboarded_users_with_the_onboarding_chat(
    client, fake_store
):
    """A pending user (onboarded_at NULL) always gets the guided onboarding
    conversation — greeting written as a tutor transcript row up front."""
    fake_store.results[("profiles", "select")] = [{"id": "user-1", "target_language": "es"}]
    response = await client.post("/sessions/start", headers=AUTH)
    assert response.status_code == 200
    body = response.json()
    assert body["kind"] == "onboarding"
    assert "Why are you learning Spanish?" in body["greeting"]

    assert fake_store.inserted_rows("sessions") == [
        {"user_id": "user-1", "status": "active", "language": "es", "kind": "onboarding"}
    ]
    # The opener is a tutor transcript row, so restore replays it first.
    transcripts = fake_store.inserted_rows("transcripts")
    assert len(transcripts) == 1
    assert transcripts[0]["speaker"] == "tutor"
    assert transcripts[0]["text"] == body["greeting"]
    assert "session_id" in transcripts[0]


@pytest.mark.asyncio
async def test_start_session_stamps_profile_language(client, fake_store):
    """The session inherits the language the profile points at — even non-default."""
    fake_store.results[("profiles", "select")] = [
        {"id": "user-1", "target_language": "fr", "onboarded_at": "2026-03-01T10:00:00Z"}
    ]
    response = await client.post("/sessions/start", headers=AUTH)
    assert response.status_code == 200
    assert fake_store.inserted_rows("sessions") == [
        {"user_id": "user-1", "status": "active", "language": "fr", "kind": "tutor"}
    ]
    assert fake_store.upserted_rows("user_languages")[0]["language"] == "fr"
    assert fake_store.updated_rows("profiles") == [
        {"values": {"target_language": "fr"}, "filters": {"id": "user-1"}}
    ]


@pytest.mark.asyncio
async def test_list_sessions(client, fake_store):
    fake_store.results[("sessions", "select")] = [
        {"id": "sess-1", "status": "completed", "recap": {"a": 1}, "language": "es"}
    ]
    response = await client.get("/sessions", headers=AUTH)
    assert response.status_code == 200
    sessions = response.json()["sessions"]
    assert sessions == [
        {
            "session_id": "sess-1",
            "status": "completed",
            "created_at": None,
            "end_time": None,
            "recap": {"a": 1},
            "language": "es",
            "kind": None,
            "greeting": None,
        }
    ]
    # Unfiltered list does not scope by language.
    assert "language" not in fake_store.select_filters_rows("sessions")[-1]


@pytest.mark.asyncio
async def test_list_sessions_paginates_limit_offset_and_total(client, fake_store):
    """limit/offset slice the list; total carries the full row count, not the page."""
    fake_store.results[("sessions", "select")] = [
        {"id": f"sess-{i:03d}", "status": "completed", "language": "es"} for i in range(105)
    ]
    response = await client.get("/sessions", params={"limit": 10, "offset": 100}, headers=AUTH)
    assert response.status_code == 200
    body = response.json()
    assert [s["session_id"] for s in body["sessions"]] == [f"sess-{i:03d}" for i in range(100, 105)]
    assert body["total"] == 105
    assert fake_store.select_ranges_rows("sessions")[-1] == (100, 109)


@pytest.mark.asyncio
async def test_list_sessions_defaults_and_cap(client, fake_store):
    """No params → default page (50); limit is capped at 100, offset floors at 0."""
    fake_store.results[("sessions", "select")] = [
        {"id": f"sess-{i:03d}", "status": "completed", "language": "es"} for i in range(105)
    ]
    response = await client.get("/sessions", headers=AUTH)
    assert response.status_code == 200
    body = response.json()
    assert len(body["sessions"]) == 50
    assert body["total"] == 105
    assert fake_store.select_ranges_rows("sessions")[-1] == (0, 49)

    # Cap: an oversized limit behaves like 100.
    response = await client.get("/sessions", params={"limit": 500}, headers=AUTH)
    assert response.status_code == 200
    assert fake_store.select_ranges_rows("sessions")[-1] == (0, 99)

    # A negative offset floors to the first page.
    response = await client.get("/sessions", params={"offset": -50}, headers=AUTH)
    assert response.status_code == 200
    assert fake_store.select_ranges_rows("sessions")[-1] == (0, 49)


@pytest.mark.asyncio
async def test_list_sessions_filters_by_language(client, fake_store):
    fake_store.results[("sessions", "select")] = [
        {"id": "sess-1", "status": "active", "language": "es"}
    ]
    response = await client.get("/sessions", params={"language": "es"}, headers=AUTH)
    assert response.status_code == 200
    assert response.json()["sessions"][0]["language"] == "es"
    assert fake_store.select_filters_rows("sessions")[-1] == {
        "user_id": "user-1",
        "language": "es",
    }


@pytest.mark.asyncio
async def test_end_session_requires_existing_session(client, fake_store):
    response = await client.post("/sessions/end", json={"session_id": "missing"}, headers=AUTH)
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_end_session_inserts_cards_and_updates_srs(
    client, fake_store, analyst_result, monkeypatch
):
    fake_store.results[("sessions", "select")] = [
        {"id": "sess-1", "user_id": "user-1", "status": "active", "language": "es"}
    ]
    fake_store.results[("transcripts", "select")] = [
        {"speaker": "user", "text": "¿Cómo digo 'I am exhausted'?"}
    ]
    fake_store.results[("cards", "select")] = [
        {"id": "card-1", "front": "exhausted", "fsrs_data": new_card_state()}
    ]

    run_kwargs: dict = {}

    async def fake_run(_prompt, deps=None, **_kwargs):
        assert deps["transcript"], "analyst must receive the transcript"
        assert any(card["id"] == "card-1" for card in deps["due_cards"])
        assert deps["target_language"] == "es"
        run_kwargs.update(_kwargs)
        return type("R", (), {"output": analyst_result})()

    monkeypatch.setattr(voca_main.post_session_agent, "run", fake_run)

    response = await client.post("/sessions/end", json={"session_id": "sess-1"}, headers=AUTH)
    assert response.status_code == 200
    # The analyst run is pinned to the session's Logfire conversation id.
    assert run_kwargs["conversation_id"] == "sess-1"
    body = response.json()
    assert body["new_cards_count"] == 1
    assert body["recap"]["next_time_preview"] == "restaurant role play"
    # "Words you spoke" is computed from the transcript, not invented by the model.
    assert body["recap"]["user_word_count"] == 5
    # The recap always carries `new_cards` so the recap page need not re-query cards.
    assert body["recap"]["new_cards"] == [
        {"type": "phrase", "front": "I am exhausted", "back": "estoy agotado"}
    ]
    # New cards: FSRS state in its own column, due immediately,
    # and stamped with the session's language.
    inserted_cards = fake_store.inserted_rows("cards")
    assert len(inserted_cards) == 1
    card_row = inserted_cards[0]
    assert card_row["fsrs_data"]  # FSRS state JSON persisted in the dedicated column
    assert card_row["next_review"]
    assert card_row["back"] == "estoy agotado"
    assert card_row["language"] == "es"

    # The reviewed card's FSRS state advanced beyond the fresh state.
    card_updates = [
        update for update in fake_store.updated_rows("cards") if "fsrs_data" in update["values"]
    ]
    assert len(card_updates) == 1
    assert card_updates[0]["values"]["next_review"]
    assert card_updates[0]["values"]["last_review"]

    # Each graded card leaves an append-only review log row (positive recalls,
    # review activity over time — fsrs_data keeps no counts).
    review_rows = fake_store.inserted_rows("card_reviews")
    assert len(review_rows) == 1
    assert review_rows[0]["card_id"] == "card-1"
    assert review_rows[0]["user_id"] == "user-1"
    assert review_rows[0]["session_id"] == "sess-1"
    assert review_rows[0]["language"] == "es"
    assert review_rows[0]["rating"] == int(Rating.Good)
    assert review_rows[0]["reviewed_at"]

    session_updates = fake_store.updated_rows("sessions")
    assert any(update["values"].get("status") == "completed" for update in session_updates)
    recap_update = next(update for update in session_updates if "recap" in update["values"])
    # The stored recap carries the same new_cards payload as the response.
    assert recap_update["values"]["recap"]["new_cards"] == [
        {"type": "phrase", "front": "I am exhausted", "back": "estoy agotado"}
    ]
    # Per-language profile upgrades no longer go anywhere: learner details are
    # inferred from conversation via the memory notebook, so /sessions/end has
    # no user_languages or profiles writes beyond cards/reviews/recap.
    assert fake_store.upserted_rows("user_languages") == []
    assert fake_store.updated_rows("profiles") == []


@pytest.mark.asyncio
async def test_end_session_skips_not_attempted_cards(client, fake_store, monkeypatch):
    result = PostSessionResult(
        new_cards=[],
        reviewed_cards=[CardGrade(card_id="card-1", outcome="not_attempted", evidence="")],
        recap=SessionRecap(
            positives=[],
            key_corrections=[],
            next_time_preview="tomorrow",
        ),
    )

    async def fake_run(_prompt, deps=None, **_kwargs):
        return type("R", (), {"output": result})()

    monkeypatch.setattr(voca_main.post_session_agent, "run", fake_run)
    fake_store.results[("sessions", "select")] = [
        {"id": "sess-1", "user_id": "user-1", "status": "active"}
    ]
    fake_store.results[("transcripts", "select")] = []
    fake_store.results[("cards", "select")] = [
        {"id": "card-1", "front": "quisiera", "back": "I would like", "fsrs_data": new_card_state()}
    ]

    response = await client.post("/sessions/end", json={"session_id": "sess-1"}, headers=AUTH)
    assert response.status_code == 200
    recap = response.json()["recap"]
    # The scorecard includes not_attempted as a null rating (list entry, no log).
    assert recap["reviewed_cards"] == [
        {"front": "quisiera", "back": "I would like", "rating": None}
    ]
    assert fake_store.inserted_rows("cards") == []
    # Only the completion update plus the recap write happened; no card/profile updates.
    assert fake_store.updated_rows("cards") == []
    assert fake_store.updated_rows("profiles") == []
    assert fake_store.upserted_rows("user_languages") == []
    # Not attempted never logs a review row.
    assert fake_store.inserted_rows("card_reviews") == []
    assert fake_store.inserted_rows("card_reviews") == []  # ungraded → no log row
    # `new_cards` is present (empty) in the stored recap even with no cards.
    recap_update = next(
        update for update in fake_store.updated_rows("sessions") if "recap" in update["values"]
    )
    assert recap_update["values"]["recap"]["new_cards"] == []


@pytest.mark.asyncio
async def test_end_session_uses_session_language(client, fake_store, monkeypatch):
    """Legacy-free sessions carry their own language: due cards and stamps follow it."""
    result = PostSessionResult(
        new_cards=[],
        reviewed_cards=[],
        recap=SessionRecap(positives=[], key_corrections=[], next_time_preview="next"),
    )

    async def fake_run(_prompt, deps=None, **_kwargs):
        assert deps["target_language"] == "fr"
        # Grading only matches cards in the session's language.
        return type("R", (), {"output": result})()

    monkeypatch.setattr(voca_main.post_session_agent, "run", fake_run)
    fake_store.results[("sessions", "select")] = [
        {"id": "sess-1", "user_id": "user-1", "status": "active", "language": "fr"}
    ]
    fake_store.results[("transcripts", "select")] = []

    response = await client.post("/sessions/end", json={"session_id": "sess-1"}, headers=AUTH)
    assert response.status_code == 200
    assert fake_store.inserted_rows("card_reviews") == []
    assert fake_store.select_filters_rows("cards")[-1] == {
        "user_id": "user-1",
        "language": "fr",
    }
    # The analyst's end run never writes learner fields anywhere.
    assert fake_store.upserted_rows("user_languages") == []
    assert fake_store.updated_rows("profiles") == []


@pytest.mark.asyncio
async def test_end_session_drops_candidates_matching_existing_cards(
    client, fake_store, monkeypatch
):
    """Backstop: a candidate whose front/back matches an existing card is never written."""
    result = PostSessionResult(
        new_cards=[
            # Punctuation/case variants of the user's existing card — must be dropped.
            CardCandidate(
                type="phrase",
                front="I am Exhausted!",
                back="estoy agotado",
                source_sentence="estoy muy agotado hoy",
                reason="(a): learner hesitated",
            ),
            # Genuinely new content — survives the backstop.
            CardCandidate(
                type="phrase",
                front="la cuenta",
                back="the bill",
                source_sentence="¿La cuenta, por favor?",
                reason="(c): tutor offered 'la cuenta' instead of improvised phrasing",
            ),
        ],
        reviewed_cards=[],
        recap=SessionRecap(positives=[], key_corrections=[], next_time_preview="next"),
    )

    async def fake_run(_prompt, deps=None, **_kwargs):
        # The read-only recent-cards feed is front/back only, language-scoped.
        assert all(set(card) == {"front", "back"} for card in deps["existing_cards"])
        return type("R", (), {"output": result})()

    monkeypatch.setattr(voca_main.post_session_agent, "run", fake_run)
    fake_store.results[("sessions", "select")] = [
        {"id": "sess-1", "user_id": "user-1", "status": "active", "language": "es"}
    ]
    fake_store.results[("transcripts", "select")] = []
    # The same rows feed both the due-card lookup and the recent-cards select;
    # front/back-only rows keep `existing_cards` compact like the real select.
    fake_store.results[("cards", "select")] = [{"front": "I am exhausted", "back": "estoy agotado"}]

    response = await client.post("/sessions/end", json={"session_id": "sess-1"}, headers=AUTH)
    assert response.status_code == 200
    assert response.json()["new_cards_count"] == 1
    # Only the non-duplicating candidate reached the cards table.
    inserted_cards = fake_store.inserted_rows("cards")
    assert [card["front"] for card in inserted_cards] == ["la cuenta"]
    # The recap's new_cards payload keeps its exact shape, minus the dropped card.
    assert response.json()["recap"]["new_cards"] == [
        {"type": "phrase", "front": "la cuenta", "back": "the bill"}
    ]
    # The recent-cards select was scoped to the user and the session's language.
    assert fake_store.select_filters_rows("cards")[-1] == {
        "user_id": "user-1",
        "language": "es",
    }


@pytest.mark.asyncio
async def test_end_session_collapses_duplicate_candidates(client, fake_store, monkeypatch):
    """Repeated items yield one card, even when the model repeats itself."""
    result = PostSessionResult(
        new_cards=[
            CardCandidate(
                type="word",
                front="gato",
                back="cat",
                source_sentence="El gato duerme.",
                reason="(a): asked 'what does gato mean?'",
            ),
            CardCandidate(
                type="word",
                front="GATO",
                back="cat",
                source_sentence="el gato duerme",
                reason="(a): asked again later",
            ),
            CardCandidate(
                type="correction",
                front="un tacos",
                back="unos tacos",
                source_sentence="Quisiero un tacos de pastor.",
                reason="(b): tutor reformulated to 'unos tacos'",
            ),
        ],
        reviewed_cards=[],
        recap=SessionRecap(positives=[], key_corrections=[], next_time_preview="next"),
    )

    async def fake_run(_prompt, deps=None, **_kwargs):
        return type("R", (), {"output": result})()

    monkeypatch.setattr(voca_main.post_session_agent, "run", fake_run)
    fake_store.results[("sessions", "select")] = [
        {"id": "sess-1", "user_id": "user-1", "status": "active", "language": "es"}
    ]
    fake_store.results[("transcripts", "select")] = []
    fake_store.results[("cards", "select")] = []

    response = await client.post("/sessions/end", json={"session_id": "sess-1"}, headers=AUTH)
    assert response.status_code == 200
    assert response.json()["new_cards_count"] == 2
    inserted_cards = fake_store.inserted_rows("cards")
    assert [card["front"] for card in inserted_cards] == ["gato", "un tacos"]


# --- Deterministic card-harvest backstop -----------------------------------------


def test_harvest_new_cards_caps_at_ten_cards():
    candidates = [
        CardCandidate(
            type="word",
            front=f"word-{index}",
            back=f"palabra-{index}",
            source_sentence="s",
            reason="(b): tutor correction",
        )
        for index in range(12)
    ]
    kept = voca_main.harvest_new_cards(candidates, [])
    assert len(kept) == 10
    assert [card.front for card in kept] == [f"word-{index}" for index in range(10)]


def test_harvest_new_cards_normalizes_before_matching():
    """Case and punctuation cannot smuggle a duplicate past the backstop."""
    existing = [{"front": "I am exhausted", "back": "¡Estoy agotado!"}]
    duplicate = CardCandidate(
        type="phrase",
        front="i am EXHAUSTED",
        back="estoy… agotado",
        source_sentence="s",
        reason="(a): asked for it",
    )
    fresh = CardCandidate(
        type="phrase",
        front="tener sed",
        back="to be thirsty",
        source_sentence="s",
        reason="(a): asked 'how do you say thirsty?'",
    )
    kept = voca_main.harvest_new_cards([duplicate, fresh], existing)
    assert [card.front for card in kept] == ["tener sed"]


def test_harvest_new_cards_drops_types_outside_the_db_whitelist():
    """LLM output can never violate the cards.type CHECK (and 500 session end).
    Only the four DB-allowed types survive; a near-miss casing is outside too."""
    candidates = [
        CardCandidate(
            type="word",
            front="gato",
            back="cat",
            source_sentence="s",
            reason="ok",
        ),
        CardCandidate(
            type="grammar",  # allowed
            front="gustar",
            back="to like",
            source_sentence="s",
            reason="ok",
        ),
        CardCandidate(
            type="vocabulary",  # plausible LLM improvisation — not a DB type
            front="ventana",
            back="window",
            source_sentence="s",
            reason="hallucinated type",
        ),
        CardCandidate(
            type="Word",  # enum-adjacent casing is still outside the whitelist
            front="perro",
            back="dog",
            source_sentence="s",
            reason="casing drift",
        ),
    ]
    kept = voca_main.harvest_new_cards(candidates, [])
    assert [card.front for card in kept] == ["gato", "gustar"]


# --- Session end: the FSRS rubric grades the whole transcript -----------------------


@pytest.mark.asyncio
async def test_end_session_sweeps_all_due_cards(client, fake_store, monkeypatch):
    """The rubric maps the entire transcript to the analyst's grading slate."""
    fake_store.results[("sessions", "select")] = [active()]
    fake_store.results[("transcripts", "select")] = [
        {"speaker": "user", "text": "¿Cómo digo 'I am exhausted'?"},
        {"speaker": "tutor", "text": "Estoy agotado"},
    ]
    fake_store.results[("cards", "select")] = [
        {"id": "card-1", "front": "quisiera", "fsrs_data": new_card_state()},
        {"id": "card-2", "front": "exhausted", "fsrs_data": new_card_state()},
    ]
    result = PostSessionResult(
        new_cards=[],
        reviewed_cards=[
            CardGrade(card_id="card-2", outcome="recognition_pass", evidence="Estoy agotado")
        ],
        recap=SessionRecap(positives=[], key_corrections=[], next_time_preview="next"),
    )

    async def fake_run(_prompt, deps=None, **_kwargs):
        # The slate contains every due card; nothing is pre-excluded.
        assert deps["due_cards"] == [
            {"id": "card-1", "front": "quisiera", "back": ""},
            {"id": "card-2", "front": "exhausted", "back": ""},
        ]
        assert deps["transcript"][-1]["text"] == "Estoy agotado"
        return type("R", (), {"output": result})()

    monkeypatch.setattr(voca_main.post_session_agent, "run", fake_run)
    response = await client.post("/sessions/end", json={"session_id": "sess-1"}, headers=AUTH)
    assert response.status_code == 200
    recap = response.json()["recap"]
    assert "lessons" not in recap
    assert recap["user_word_count"] >= 1
    review_rows = fake_store.inserted_rows("card_reviews")
    assert [row["card_id"] for row in review_rows] == ["card-2"]
    assert review_rows[0].get("lesson_id") is None


# --- translate + harvest backstops -----------------------------------------------------------------


@pytest.mark.asyncio
async def test_end_session_rejects_already_ended_without_rerunning_agents(
    client, fake_store, monkeypatch
):
    """A completed session cannot be ended twice; the analyst must never run again."""
    calls = 0

    async def fail_run(_prompt, deps=None, **_kwargs):
        nonlocal calls
        calls += 1
        raise AssertionError("post-session agent ran on an already-ended session")

    monkeypatch.setattr(voca_main.post_session_agent, "run", fail_run)
    fake_store.results[("sessions", "select")] = [
        {"id": "sess-1", "user_id": "user-1", "status": "completed"}
    ]
    response = await client.post("/sessions/end", json={"session_id": "sess-1"}, headers=AUTH)
    assert response.status_code == 409
    assert calls == 0
    # No transcript fetch or card writes happened either.
    assert fake_store.select_filters_rows("transcripts") == []
    assert fake_store.inserted_rows("cards") == []


@pytest.mark.asyncio
async def test_translate_requires_a_verified_user(client, monkeypatch):
    async def fail_run(_prompt, **_kwargs):
        raise AssertionError("translator ran without a verified user")

    monkeypatch.setattr(voca_main.translator_agent, "run", fail_run)
    response = await client.post(
        "/translate", json={"text": "hola", "source_lang": "es", "target_lang": "en"}
    )
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_translate_uses_the_model(client, monkeypatch):
    async def fake_run(_prompt, **_kwargs):
        return type("R", (), {"output": "Hello"})()

    monkeypatch.setattr(voca_main.translator_agent, "run", fake_run)
    response = await client.post(
        "/translate",
        json={"text": "hola", "source_lang": "es", "target_lang": "en"},
        headers=AUTH,
    )
    assert response.status_code == 200
    assert response.json() == {"translation": "Hello"}


def test_rating_map_is_used_for_graded_outcomes():
    from voca.services.srs import VOCA_RATING_MAP

    assert VOCA_RATING_MAP.get("not_attempted") is None  # unknown outcomes are skipped
    assert VOCA_RATING_MAP.get("pass") == Rating.Good


# --- Effective profile + language-scoped due cards -------------------------------


@pytest.mark.asyncio
async def test_effective_profile_pins_the_requested_language(fake_store):
    """target_language is pinned to the requested language; no learner-field reads.

    Learner details (interests, level, aims) are inferred from conversation via
    the memory notebook — the profile is identity + language pointer only.
    """
    fake_store.results[("profiles", "select")] = [{"id": "user-1", "target_language": "es"}]

    effective = await fetch_effective_profile("user-1", "fr")

    assert effective["target_language"] == "fr"  # pinned to the requested language


async def test_effective_profile_falls_back_to_the_profile_pointer(fake_store):
    """No session language: the profile's pointer decides."""
    fake_store.results[("profiles", "select")] = [{"id": "user-1", "target_language": "es"}]

    effective = await fetch_effective_profile("user-1", None)


    assert effective["target_language"] == "es"


async def test_effective_profile_without_profile_row_uses_the_default(fake_store):
    """A missing profile row (trigger failure) still yields a usable language."""
    fake_store.results[("profiles", "select")] = []

    effective = await fetch_effective_profile("user-1", None)


    assert effective["target_language"] == DEFAULT_LANGUAGE


@pytest.mark.asyncio
async def test_fetch_due_cards_scopes_by_language(fake_store):
    await fetch_due_cards("user-1", "fr")
    assert fake_store.select_filters_rows("cards")[-1] == {

        "user_id": "user-1",
        "language": "fr",
    }

    # Without a language, no filter is applied (callsite decides the scope).
    await fetch_due_cards("user-1")

@pytest.mark.asyncio
async def test_end_session_recap_includes_rubric_grade_outcomes_only_internally(
    client, fake_store, monkeypatch
):
    """Grading is internal: the recap never exposes FSRS statuses or bonus marks."""
    fake_store.results[("sessions", "select")] = [active()]
    fake_store.results[("transcripts", "select")] = [
        {"speaker": "user", "text": "Quisiera un cortado, por favor."}
    ]
    fake_store.results[("cards", "select")] = [
        {"id": "card-1", "front": "quisiera", "fsrs_data": new_card_state()}
    ]
    result = PostSessionResult(
        new_cards=[],
        reviewed_cards=[CardGrade(card_id="card-1", outcome="strong_pass", evidence="lo usó")],
        recap=SessionRecap(positives=[], key_corrections=[], next_time_preview="next"),
    )

    async def fake_run(_prompt, deps=None, **_kwargs):
        return type("R", (), {"output": result})()

    monkeypatch.setattr(voca_main.post_session_agent, "run", fake_run)
    response = await client.post("/sessions/end", json={"session_id": "sess-1"}, headers=AUTH)
    assert response.status_code == 200
    recap = response.json()["recap"]
    # The scorecard is visible but schedule- and jargon-free: rating int only.
    assert recap["reviewed_cards"] == [{"front": "quisiera", "back": "", "rating": 4}]
    serialized = str(recap)
    for token in ("lessons", "bonus", "⭐", "strong_pass", "card_id", "fsrs", "next_review"):
        assert token not in serialized
    # The rating landed in the review log.
    assert fake_store.inserted_rows("card_reviews")[0]["rating"] == 4


# --- Onboarding: language pick + the guided conversation -------------------------


@pytest.mark.asyncio
async def test_onboarding_start_picks_the_language(client, fake_store):
    """A first pick stamps the language row (practice stamp) and creates the
    guided conversation + opener transcript. The pointer does NOT move here:
    it switches at completion, so an abandoned pick strands nobody."""
    response = await client.post("/onboarding/start", json={"language": "es"}, headers=AUTH)
    assert response.status_code == 200
    body = response.json()
    assert body["kind"] == "onboarding"
    assert body["language"] == "es"
    assert "Why are you learning Spanish?" in body["greeting"]

    assert fake_store.updated_rows("profiles") == []
    upserts = fake_store.upserted_rows("user_languages")
    assert upserts == [
        {
            "user_id": "user-1",
            "language": "es",
            "last_practiced_at": upserts[0]["last_practiced_at"],
        }
    ]
    assert fake_store.inserted_rows("sessions") == [
        {"user_id": "user-1", "status": "active", "language": "es", "kind": "onboarding"}
    ]
    transcripts = fake_store.inserted_rows("transcripts")
    assert len(transcripts) == 1 and transcripts[0]["speaker"] == "tutor"
    assert transcripts[0]["text"] == body["greeting"]


@pytest.mark.asyncio
async def test_onboarding_start_revalidates_the_language(client, fake_store):
    fake_store.results[("profiles", "select")] = [{"id": "user-1"}]
    response = await client.post("/onboarding/start", json={"language": "zz"}, headers=AUTH)
    assert response.status_code == 400
    assert not fake_store.inserted_rows("sessions")


@pytest.mark.asyncio
async def test_onboarding_start_rejoins_an_open_onboarding_conversation(client, fake_store):
    """A pending user re-requesting (reload, double-click) rejoins their open
    guided conversation instead of creating a second one."""
    fake_store.results[("profiles", "select")] = [{"id": "user-1", "target_language": "es"}]
    fake_store.results[("sessions", "select")] = [
        {
            "id": "sess-9",
            "user_id": "user-1",
            "status": "active",
            "language": "es",
            "kind": "onboarding",
        }
    ]
    response = await client.post("/onboarding/start", json={"language": "es"}, headers=AUTH)
    assert response.status_code == 200
    body = response.json()
    assert body["session_id"] == "sess-9"
    # Rejoin: no new session, no second greeting.
    assert fake_store.inserted_rows("sessions") == []


@pytest.mark.asyncio
async def test_onboarding_start_accepts_a_bodyless_rejoin(client, fake_store):
    """The /onboarding page's mount check rejoins a pending learner by POSTing
    with NO JSON body at all — the endpoint must not 422 on the missing body
    (it did while the request model was still required)."""
    fake_store.results[("profiles", "select")] = [{"id": "user-1", "target_language": "es"}]
    fake_store.results[("sessions", "select")] = [
        {
            "id": "sess-9",
            "user_id": "user-1",
            "status": "active",
            "language": "es",
            "kind": "onboarding",
        }
    ]
    response = await client.post("/onboarding/start", headers=AUTH)
    assert response.status_code == 200
    assert response.json()["session_id"] == "sess-9"
    assert fake_store.inserted_rows("sessions") == []
    assert len(fake_store.inserted_rows("transcripts")) == 0
    assert fake_store.updated_rows("profiles") == []


@pytest.mark.asyncio
async def test_onboarding_start_rejects_an_already_onboarded_language(client, fake_store):
    """One guided conversation per language: the picker never offers an
    onboarded language, and the endpoint 409s if asked anyway."""
    fake_store.results[("user_languages", "select")] = [{"onboarded_at": "2026-03-01T10:00:00Z"}]

    response = await client.post("/onboarding/start", json={"language": "es"}, headers=AUTH)
    assert response.status_code == 409
    assert fake_store.inserted_rows("sessions") == []


@pytest.mark.asyncio
async def test_onboarding_start_onboards_a_new_language_after_completion(client, fake_store):
    """The add-mode flow: a fully onboarded user picks a second language and
    gets its own guided conversation — without touching the profile pointer
    (which moves at completion) and without re-running the other language."""
    fake_store.results[("user_languages", "select")] = []  # fr not onboarded yet
    response = await client.post("/onboarding/start", json={"language": "fr"}, headers=AUTH)
    assert response.status_code == 200
    body = response.json()
    assert body == {
        "session_id": body["session_id"],
        "language": "fr",
        "kind": "onboarding",
        "greeting": body["greeting"],
    }
    assert "Why are you learning French?" in body["greeting"]
    assert fake_store.updated_rows("profiles") == []
    assert fake_store.inserted_rows("sessions") == [
        {"user_id": "user-1", "status": "active", "language": "fr", "kind": "onboarding"}
    ]


@pytest.mark.asyncio
async def test_onboarding_start_bodyless_without_open_session_is_404(client, fake_store):
    """A bodyless call is rejoin-only: with no open guided conversation there
    is nothing to resume — the /onboarding page falls back to its pick step
    (completed users land there legitimately to add a language)."""
    response = await client.post("/onboarding/start", headers=AUTH)
    assert response.status_code == 404
    assert fake_store.inserted_rows("sessions") == []


@pytest.mark.asyncio
async def test_end_session_finalizes_onboarding_without_the_analyst(
    client, fake_store, monkeypatch
):
    """Ending a guided onboarding session stamps completion; no cards, reviews,
    recap, and no analyst run — a meta-conversation, never a lesson."""

    async def fail_run(_prompt, deps=None, **_kwargs):
        raise AssertionError("the analyst must never run on an onboarding session")

    monkeypatch.setattr(voca_main.post_session_agent, "run", fail_run)
    fake_store.results[("sessions", "select")] = [
        {
            "id": "sess-1",
            "user_id": "user-1",
            "status": "active",
            "language": "es",
            "kind": "onboarding",
        }
    ]
    response = await client.post("/sessions/end", json={"session_id": "sess-1"}, headers=AUTH)
    assert response.status_code == 200
    assert response.json() == {"status": "session ended", "recap": None, "new_cards_count": 0}
    # Onboarding state finalized: the per-language stamp + global stamp + the
    # pointer moving to the session's language (only moved at completion).
    profile_updates = fake_store.updated_rows("profiles")
    assert len(profile_updates) == 1
    assert profile_updates[0]["values"]["onboarded_at"]
    assert profile_updates[0]["values"]["target_language"] == "es"
    assert fake_store.updated_rows("profiles")[0]["filters"] == {"id": "user-1"}
    upserts = fake_store.upserted_rows("user_languages")
    assert upserts == [
        {"user_id": "user-1", "language": "es", "onboarded_at": upserts[0]["onboarded_at"]}
    ]
    session_updates = fake_store.updated_rows("sessions")
    assert any(update["values"].get("status") == "completed" for update in session_updates)
    assert fake_store.inserted_rows("cards") == []
    assert fake_store.inserted_rows("card_reviews") == []
    # The analyst branch (transcript fetch etc.) never ran.
    assert fake_store.select_filters_rows("transcripts") == []


# --- Auth resilience: transient auth-service failures never 401 the learner ---


def _stub_auth(monkeypatch, behavior):
    """Replace JWT verification with `behavior(token)`; counts the attempts."""
    calls = {"n": 0}

    async def _no_sleep(_seconds):
        pass

    def verify(token):
        calls["n"] += 1
        return behavior(token)

    monkeypatch.setattr(voca_main, "verify_token", verify)
    monkeypatch.setattr(voca_main, "_backoff_sleep", _no_sleep)
    return calls


@pytest.mark.asyncio
async def test_auth_transient_failure_is_503_not_401_after_retries(client, fake_store, monkeypatch):
    """An TransientAuthError ("timed out" / JWKS blip) is NOT a
    credential problem: it is retried, and exhaustion answers 503 — retryable,
    while 401 would tell the learner their token is bad."""
    calls = _stub_auth(
        monkeypatch, lambda _t: (_ for _ in ()).throw(TransientAuthError("timed out"))
    )
    response = await client.get("/sessions", headers=AUTH)
    assert response.status_code == 503
    assert "momentarily unreachable" in response.json()["detail"]
    assert calls["n"] == 3  # the attempts budget, not a single blind 401


@pytest.mark.asyncio
async def test_auth_recovers_from_a_blip_mid_retries(client, fake_store, monkeypatch):
    """An auth-service blip that clears during the backoff never surfaces."""
    state = {"failures_left": 2}

    def behavior(_token):
        if state["failures_left"] > 0:
            state["failures_left"] -= 1
            raise TransientAuthError("timed out")
        return {"sub": "user-1"}

    calls = _stub_auth(monkeypatch, behavior)

    response = await client.get("/sessions", headers=AUTH)
    assert response.status_code == 200
    assert calls["n"] == 3  # two transient blips + one success


@pytest.mark.asyncio
async def test_auth_rejection_401s_immediately_without_retries(client, fake_store, monkeypatch):
    """A definitive rejection (invalid/expired token) stays a fast 401 — no
    retry budget wasted on a genuinely bad token."""
    calls = _stub_auth(monkeypatch, lambda _t: (_ for _ in ()).throw(jwt.InvalidTokenError("Bad JWT")))
    response = await client.get("/sessions", headers=AUTH)
    assert response.status_code == 401
    assert calls["n"] == 1


# --- The JWT-time profile guarantee (voca.db.engine seam) -------------------------


@pytest.mark.asyncio
async def test_get_current_user_guarantees_the_profile_row(client, fake_store, monkeypatch):
    """get_current_user calls the engine's profile guarantee after verification —
    the seam the fake's no-op stub sits on (patched here with a recorder)."""
    seen = []

    async def recording_ensure(user_id):
        seen.append(user_id)

    from voca.db import engine as engine_module

    monkeypatch.setattr(engine_module, "ensure_profile", recording_ensure)
    response = await client.get("/sessions", headers=AUTH)
    assert response.status_code == 200
    assert seen == ["user-1"]
