# `voca.db` — the data-access layer

One client, per-table query modules, one async discipline. This file is the
navigation + policy doc for coding agents working in this package: read it
before adding or changing a query.

## Module map

- `client.py` — the single construction point for the Supabase (service-role)
  client, built lazily from `voca.settings.get_settings()`. Every `voca.db`
  module — and main.py's auth dependency — resolves it via `get_client()` at
  call time; tests inject fakes by patching this module's `_client` (the
  `fake_supabase` fixture in `tests/conftest.py`).
- `async_.py` — `run_db()`, the one spelling for executing a blocking PostgREST
  call off the event loop. Every function in this package is `async` and ends
  its query chain with `await run_db(...)`; nothing else threads DB calls.
- `profiles.py` / `sessions.py` / `transcripts.py` / `cards.py` /
  `user_languages.py` — per-table query functions.
- Cross-table flows live beside their primary table (`complete_onboarding` in
  `user_languages.py`); route-level orchestration (`end_session`) stays in the
  route layer (main.py) and composes these modules.

Rules of thumb for edits: a new query on an existing table joins its module;
multi-statement flows are named functions here (or route-level composition when
they are route-specific); never call `.execute()` directly or import the client
glob — end the chain in `run_db(get_client().table(...))`.

## Transaction policy — autocommit, on purpose (owner decision)

There are no transactions and no Postgres RPCs by decision: every PostgREST
call autocommits, so every multi-step sequence is NON-ATOMIC — a failure
mid-sequence leaves the earlier steps applied. The flows below order their
writes so each failure mode is predictable; this is the contract, not an
accident. Adding an RPC/migration to "make it atomic" is an owner decision —
raise it, don't do it silently.

- `complete_onboarding` (user_languages.py):
  profiles.update(onboarded_at, target_language)
  → user_languages.upsert(user_id, language, onboarded_at)
  → sessions.update(status=completed, end_time).
  Fully idempotent: all three writes are full-value updates/upserts keyed by
  stable ids, so replaying the flow converges to the same state. A crash
  after any step is healed by re-running it — the onboarding agent's finish
  tool and /sessions/end both finalize, whichever runs first.

- `apply_fsrs_review` (cards.py):
  cards.select(fsrs_data)
  → cards.update(new FSRS state, next_review, last_review)
  → card_reviews.insert(review log).
  A crash between the card update and the log insert leaves the FSRS
  schedule advanced with no log row — progress metrics undercount, but the
  schedule stays correct. NOT replay-safe by itself: a re-run grades from
  the already-advanced state and would double-advance and double-log; the
  ended-session 409 guard on /sessions/end (below) is what prevents replay.

- `end_session` (main.py):
  ownership + active-status 409 guard
  → reads (transcript, due cards, recent cards)
  → post-session analyst run (the expensive LLM step, deliberately before
    any write)
  → sessions.update(status=completed, end_time)   [point of no return]
  → cards.insert(new cards)
  → card_reviews.insert per graded card
  → sessions.update(recap).
  The status flip is deliberately placed after the analyst run: a crash
  before it leaves a retryable active session; a crash after it leaves a
  completed session missing cards/recap — predictable, visible partial
  state, and /sessions/end refuses to re-run (409), so nothing is ever
  double-written. `new card rows` carry their FSRS state inline, and each
  card insert is one batch call, so the card step is a single autocommit.
