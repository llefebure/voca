# Voca — Architecture principles

This is the canonical statement of Voca's architecture principles — the durable "why"s behind the
system, read before starting any change and used during code review as the yardstick. It is not an
operations manual: how to run, test, and change the repo lives in [`AGENTS.md`](AGENTS.md); this
file is what a change must respect.

## How this file is used

1. **Before a change** — read the principles and note which ones apply to the change you're making.
2. **In review** — evaluate the change against each principle and call out conflicts explicitly.
   A conflict is a review comment, not a silent exception.

## The system in one paragraph

Voca is an AI language-learning app — the interface is English, the language being learned is
user-selectable (Spanish and French today). One continuous conversation with the tutor is the whole
interface: replies stream token by token with speech synthesis, and whenever structured content
helps, the tutor emits tool events (`show_panel`/`hide_panel`) that a canvas panel beside the chat
renders; panel state persists in `transcripts.payload` so a restore simply replays it. Each
supported language gets a guided onboarding conversation that seeds a per-learner memory notebook,
and at session end an analyst grades recall against the FSRS rubric, harvests new review cards, and
writes the recap. The backend is FastAPI + `pydantic-ai` on a single LLM lane (direct Ollama
Cloud); the frontend is Next.js; all identity and app data live in Postgres on Neon with Managed
Better Auth — the backend reaches it over direct Postgres, the browser only through Neon's Data
API under RLS.

## Principles

### 1. The conversation is the interface

- **Rule:** One continuous conversation per session; any structured UI is produced by an agent tool call (`show_panel`/`hide_panel`), typed on the wire, and persisted in `transcripts.payload` for replay — never a hard-coded phase machine, planner agent, or a second UI channel.
- **Why:** The Opener→Small Talk→Lesson→Debrief machine and planner/grader agents were removed (`plans/tutor-canvas.md`): rigid, impersonal, duplicated state the conversation already carries. Tools keep structure model-driven and restore-safe. The conversation is also the record: learner facts (interests, level, aims) are never stored as forms — they are inferred from the conversation into the per-learner memory notebook (`src/voca/services/memory.py`) by the onboarding agent and the session-end analyst; the tutor reads it, it doesn't write.
- **Where it shows up:** `src/voca/agents/tutor_agent.py` (tools + gemma leak capture), `src/voca/services/panel_content.py`, `transcripts.payload` restore, `frontend/app/api/chat/route.ts` (typed data parts), `frontend/components/panel/`.
- **A conflict looks like:** a new phase/state machine, a `sessions` column for panel state, or UI structured content hard-wired outside a tool event.

### 2. One model lane

- **Rule:** Every agent — tutor, onboarding, session-end analyst, translator — is constructed with `model=voca_model` from `voca.services.llm`, which resolves the single model setting via `voca.settings` and serves the lane from direct Ollama Cloud. No agent picks its own model or model settings (stay at defaults; perf concerns are raised from real use, not pre-tuned).
- **Why:** One point where model choice lives; no per-agent divergence; offline agent tests can assume one lane.
- **Where it shows up:** `src/voca/services/llm.py`; the four construction sites (`src/voca/agents/*.py`, and `/translate` in `src/voca/main.py`) — `voca_model` is the one symbol a search enumerates completely. Related but separate: speech synthesis has its own one-speech-model lane — browser-side now (`phonon-tts`, `frontend/lib/phonon-tts.ts`; the one multilingual checkpoint streams from a private Neon bucket through the backend's `/tts/assets` routes; voice = per-language default in `lib/languages.ts`).
- **A conflict looks like:** an `Agent(...)` with a model other than `voca_model`, or a per-feature model override knob.

### 3. DB-canonical truths, drift-guarded

- **Rule:** Facts defined in the database (today: supported languages via the `public.language_code` domain) are owned by the DB; every code mirror must mirror the migrations exactly, and a test enforces it by parsing `db/migrations/`.
- **Why:** Hand-synced lists rot silently; the drift guard turns divergence into a failing test, and the DB stays the single place the fact lives (adding a language = one ALTER DOMAIN migration + entries in both maps).
- **Where it shows up:** the `db/migrations/` domain (baseline `db/migrations/0001`); `src/voca/services/languages.py` + `tests/test_language_domain.py`; `frontend/lib/languages.ts` + `frontend/tests/languages.test.ts` (same parse in Vitest).
- **A conflict looks like:** updating a code map without the migration (or vice versa), or standing up a second store for a DB-defined fact.

### 4. Deterministic by default

- **Rule:** The offline test suite (`test`) is fully offline and deterministic — green without network/Ollama Cloud or Neon; anything reaching a live service sits behind the `integration` marker and runs only by explicit opt-in (`test:all`). The frontend mirrors this (Vitest with mocked Neon client/backend fetch; the browser smoke suite is explicitly not part of the gate).
- **Why:** Agents iterate constantly and need always-green hermetic gates; env-dependent defaults lie. Live behavior gets explicit opt-in where it is visible and cheap to rerun.
- **Where it shows up:** `pyproject.toml` (`addopts`, `integration` marker), `tests/conftest.py` (offline fakes at the `voca.db.engine` seam, stubbed JWT verifier, TestModel), `tests/test_integration_llm.py`, `frontend/tests/helpers/`.
- **A conflict looks like:** a default-gate test that dials Ollama Cloud/Neon, or live behavior creeping out of the marker without an owner call.

### 5. Schema changes only through migrations

- **Rule:** Every Postgres change is an append-only file in `db/migrations/`, created only through the `migration:new` scaffolding (never a hand-typed filename), applied everywhere by the ledger-backed migration replay.
- **Why:** The script stamps `NNNN_slug.sql` and refuses overwrites so per-branch ledgers can't skip or double-apply; editing applied files breaks every other Neon branch.
- **Where it shows up:** `scripts/new_migration.py` (`migration:new`), `scripts/db_migrate.py` (`public.schema_migrations` ledger), the Taskfile entries, `neon.ts` branch policy (per-worktree branches, TTL 7d, production as default branch).
- **A conflict looks like:** raw SQL applied outside a migration file, a second edit to an applied migration, or hand-numbered `NNNN_` names.

### 6. The security boundary sits at the backend

- **Rule:** The browser holds only publishable, browser-exposed config and reaches data purely as the Data API `authenticated` role behind RLS; every privileged read/write is backend-side over direct Postgres (owner role, RLS bypassed) and must scope rows by the JWT-verified `user_id`. Any new browser-writable table (or privilege) gets its scoped RLS policy in a migration first.
- **Why:** RLS is the browser's *only* gate — e.g. transcripts has no INSERT policy (the browser can't fabricate tutor rows) and `agent_memory` is revoked from every API role — while the backend's authorization comes from `verify_token` → `get_current_user`, never from client-supplied ids. This is the Neon restatement of the old service-role/anon-key split: same trust boundary, different mechanics.
- **Where it shows up:** the RLS section + policy comments in `db/migrations/0001` (+`0002`), `src/voca/services/auth.py` (JWKS verification, backend never mints), `src/voca/main.py` `get_current_user` + `engine.ensure_profile`, `src/voca/services/store.py` (SQL whitelist, bound params), `frontend/lib/neon.ts`, and `vercel.json` + `frontend/lib/backend-url.ts` (production: the backend is a private service; the browser reaches it only through same-origin Next route handlers over the frontend's service binding).
- **A conflict looks like:** a route trusting an unverified id, a privileged credential in a browser-exposed (`NEXT_PUBLIC_*`) variable, or a browser-accessible table whose policies aren't pinned.

### 7. One settings seam, one env-file generator

- **Rule:** Every backend environment variable resolves through `voca.settings.get_settings()`; defaults are declared once in `ENV_DEFAULTS` and shared with `scripts/worktree_env.py` (a drift-guard test fails if either side re-hardcodes); Python never loads environment files itself — the Taskfile injects one into every process.
- **Why:** One construction point keeps code, per-Neon-branch generated environment files, and tests from diverging (`tests/test_settings.py` pins both sides).
- **Where it shows up:** `src/voca/settings.py`, `tests/test_settings.py`, `scripts/worktree_env.py`, Taskfile `dotenv:` entries.
- **A conflict looks like:** `os.getenv` outside `settings.py`, or a second defaults list.

### 8. Multi-step writes are autocommit, ordered on purpose

- **Rule:** No transactions and no Postgres RPCs: multi-step flows are ordered, analyzed-for-partial-state sequences (idempotent, or explicitly 409-guarded), documented in `src/voca/db/AGENTS.md`; changing that policy is an owner decision raised explicitly, never done silently.
- **Why:** The data layer's partial-failure semantics are predictable by design; an accidental RPC would silently change every flow that depends on non-atomicity.
- **Where it shows up:** `src/voca/db/AGENTS.md` (the contract), `src/voca/db/user_languages.py::complete_onboarding`, `src/voca/db/cards.py::apply_fsrs_review`, the `end_session` ordering in `src/voca/main.py`.
- **A conflict looks like:** adding an RPC or a "make it atomic" migration without an owner decision line.

## Relationship to the other docs

- `ARCHITECTURE.md` (this file) states *principles and the why* — durable, changes rarely, is the review yardstick. It never contains commands, environment-variable assignments, ports, or layout trees.
- Root [`AGENTS.md`](AGENTS.md) is the *operational guide* — stack, commands, environment, conventions, worktree topology. Module `AGENTS.md`s (`src/voca/db/`, `frontend/`) plus `src/voca/prompts/README.md` are *behavior details*. `plans/` is *decision history*; the README is the landing page.
- **Tie-break:** on a "why" disagreement this file wins; on an operational "how", `AGENTS.md` wins. A contradiction of schema/test-verified facts means one of the docs is stale — verify against code/tests and fix the doc.
