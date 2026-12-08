# Plan: root-level `ARCHITECTURE.md` with architecture principles (#31)

**Estimate: small** — one docs-only PR. **Status: plan ready — owner decisions listed at the bottom; implementation is dispatched only after approval.**

## Summary

- Investigated this checkout: root `AGENTS.md` (+ `src/voca/db/AGENTS.md`, `frontend/AGENTS.md`), README, `voca.settings`, `services/llm.py`, `voca.db` engine seam + `services/store.py`, migrations, test markers, auth/RLS split, language drift guards.
- All six seed principles are validated by real code; seed 6 needs a Neon rebase of its vocabulary (owner role + RLS replaced service-role/anon keys).
- Found three doc-rot spots beyond the README: root `AGENTS.md`'s `db/` layout comment still names the deleted `client.py`/`async_.py`/`run_db`; root `AGENTS.md` claims user-id columns are **TEXT** while the schema keeps them **UUID** (schema is canonical); `services/languages.py`'s docstring cites a `supabase/migrations/` path.
- Proposed two additional principles (single Settings seam; ordered autocommit writes) and one optional merge ("the conversation is the record" into principle 1) — owner keeps/merges/drops.

## What the investigation found (per seed)

| Seed | Verdict | Evidence |
|---|---|---|
| 1. Conversation is the interface | Validated; sharpen wording | `agents/tutor_agent.py` (`show_panel`/`hide_panel` + leak capture), `services/panel_content.py`, panel state replays from `transcripts.payload` rows (no session column); `plans/tutor-canvas.md` records the planner/phase-machine removal. `README.md` still claims the deleted `session_planner_agent`, the Opener→Small Talk→Lesson→Debrief phases, and `POST /sessions/plan` (no such route in `main.py`). |
| 2. One model lane | Validated; add nuance | `services/llm.py` = single `voca_model` from `LLM_MODEL`; every agent constructs with it (tutor, onboarding, analyst in `agents/*`, translator in `main.py`). TTS is a *separate* single multilingual speech model (`phonon:40m-multilingual`, voice→language) configured in `frontend/lib/languages.ts` — the principle must scope to LLMs or it looks contradicted. |
| 3. DB-canonical, drift-guarded | Validated; stronger than stated | `db/migrations/0001` domain is canonical; **both** maps are drift-guarded by parsing migrations: `tests/test_language_domain.py` (Python) and `frontend/tests/languages.test.ts` (Vitest). "Adding a language = one ALTER DOMAIN migration + entries in both maps" holds. |
| 4. Deterministic by default | Validated | `pyproject.toml` `addopts = "-m 'not integration'"` + `integration` marker; `task test` vs `test:all` (overrides addopts); `tests/conftest.py` seeds env, fakes the store at the `voca.db.engine` seam, stubs JWT, TestModel for agents; frontend mirrors with mocked Neon client/backend fetch; `test:e2e` is explicitly not part of the gate. |
| 5. Migrations only | Validated | `scripts/new_migration.py` is the only file-creation path (sanitized names, refuses overwrite, next-number logic); `scripts/db_migrate.py` keyed on `NNNN` prefix with `public.schema_migrations` ledger; production migrates via `production:migrate`/`db:migrate` on the production branch. |
| 6. Security split | Validated in intent; **vocabulary stale** | There is no service-role/anon key in the Neon world.Backend pool = direct Postgres as **database owner** (bypasses RLS, "exactly as the Supabase service role did" — see `services/store.py` + the baseline's RLS comment), authorization via `services/auth.py` JWT verification → `get_current_user` → `user_id` filters; browser = Data API `authenticated` role gated **only** by RLS policies (e.g. transcripts has no INSERT policy; `agent_memory` tables revoked from every API role). Browser env holds only `NEXT_PUBLIC_*`. |

**Recorded decisions that contradict the seeds (or each other): none** — but root `AGENTS.md` contains three factual rots (listed above) that a cross-linking PR should fix while touching it. The `TEXT`-vs-`UUID` claim is the sharpest: `db/migrations/0001` and the RLS comment say UUID/`neon_auth.user(id)`, so the doc must be corrected to match the schema.

## Proposed file structure of `ARCHITECTURE.md` (repo root)

```markdown
# Voca — Architecture principles
<2-line intro: what this file is/is not; read order relative to AGENTS.md>

## How this file is used
1. **Before a change** — read the principles; note which ones apply
   to the change you're making.
2. **In review** — evaluate the change against each principle and
   call out conflicts explicitly.
<one line: a conflict is a review comment, not a silent exception>

## The system in one paragraph
<the one-paragraph system description; no commands, no env lists>

## Principles
### 1. <Name>
- **Rule:** <one line, imperative>
- **Why:** <the durable reason>
- **Where it shows up:** <exact code pointers>
- **A conflict looks like:** <one line, optional but recommended>

## Relationship to the other docs
<principles vs. operations vs. module details vs. decision history, with tie-break>
```

**Relationship to AGENTS.md** (fixed wording for the "Relationship" section):

- `ARCHITECTURE.md` states *principles and the why* — durable, changes rarely, is the review yardstick. It never contains a command, env var, port, or layout tree.
- Root `AGENTS.md` is the *operational guide* — stack, commands, env, conventions, worktree topology. Module `AGENTS.md`s (`src/voca/db/`, `frontend/`) plus `src/voca/prompts/README.md` are *behavior details*. `plans/` is *decision history*; README is the landing page.
- **Tie-break:** on a "why" disagreement this file wins; on an operational "how", AGENTS.md wins. A contradiction of schema/test-verified facts means one of the docs is stale — verify against code/tests and fix the doc.

## Final principle set (drafted; owner refines)

Seeds, refined; additions flagged. Each has rule + why + code pointer, per the issue's format.

**P1. The conversation is the interface** *(seed 1)*
- Rule: One continuous conversation per session; any structured UI is produced by an agent tool call (`show_panel`/`hide_panel`), typed on the wire, and persisted in `transcripts.payload` for replay — never a hard-coded phase machine, planner agent, or a second UI channel.
- Why: The Opener→Small Talk→Lesson→Debrief machine and planner/grader agents were removed (`plans/tutor-canvas.md`): rigid, impersonal, duplicated state the conversation already carries. Tools keep structure model-driven and restore-safe.
- Where: `agents/tutor_agent.py` (tools + gemma leak capture), `services/panel_content.py`, `transcripts.payload` restore, `frontend/app/api/chat/route.ts` (typed data parts), `components/panel/`.
- A conflict looks like: a new phase/state machine, a `sessions` column for panel state, or UI structured content hard-wired outside a tool event.

**P1b (optional merge, owner decision). The conversation is the record** — learner facts (interests, level, aims) are never stored as forms; they are inferred from the conversation into the per-learner memory notebook (`services/memory.py`) by the onboarding agent and the session-end analyst (tutor reads it, doesn't write). Fold into P1's Why or keep as its own short principle.

**P2. One model lane** *(seed 2)*
- Rule: Every agent — tutor, onboarding, session-end analyst, translator — is constructed with `model=voca_model` from `voca.services.llm`, which resolves the single `LLM_MODEL` via `voca.settings`. No agent picks its own model or model settings (stay at defaults; perf concerns are raised from real use, not pre-tuned).
- Why: One point where model choice lives; no per-agent divergence; offline agent tests can assume one lane.
- Where: `services/llm.py`; the four construction sites (`agents/*.py`, `main.py` /translate) — `grep -rn "voca_model" src` shows the closed set. Related but separate: TTS has its own one-speech-model lane (`phonon:40m-multilingual`, voice determines language) in `frontend/lib/languages.ts` + `app/api/tts`.
- A conflict looks like: an `Agent(...)` with a model other than `voca_model`, or a per-feature model override knob.

**P3. DB-canonical truths, drift-guarded** *(seed 3)*
- Rule: Facts defined in the database (today: supported languages via the `public.language_code` domain) are owned by the DB; every code mirror must mirror the migrations exactly, and a test enforces it by parsing `db/migrations/`.
- Why: Hand-synced lists rot silently; the drift guard turns divergence into a failing test, and the DB stays the single place the fact lives (adding a language = one ALTER DOMAIN migration + entries in both maps).
- Where: `db/migrations/` domain; `services/languages.py` + `tests/test_language_domain.py`; `frontend/lib/languages.ts` + `frontend/tests/languages.test.ts` (same parse in Vitest).
- A conflict looks like: updating a code map without the migration (or vice versa), or standing up a second store for a DB-defined fact.

**P4. Deterministic by default** *(seed 4)*
- Rule: `uv run task test` is fully offline and deterministic — green without Ollama or Neon; anything reaching a live service sits behind the `integration` marker and runs only via `task test:all`. Frontend mirrors this (Vitest with mocked Neon client/backend fetch; browser smoke `test:e2e` is explicitly not part of the gate).
- Why: Agents iterate constantly and need always-green hermetic gates; env-dependent defaults lie. Live behavior gets explicit opt-in where it is visible and cheap to rerun.
- Where: `pyproject.toml` (`addopts`, `integration` marker), `tests/conftest.py` (offline fakes at the `voca.db.engine` seam, stubbed JWT verifier, TestModel), `tests/test_integration_llm.py`; `frontend/tests/helpers/`.
- A conflict looks like: a default-gate test that dials Ollama/Neon, or live behavior creeping out of the marker without an owner call.

**P5. Schema changes only through migrations** *(seed 5)*
- Rule: Every Postgres change is an append-only file in `db/migrations/`, created only by `uv run task migration:new -- <snake_case_name>` (never a hand-typed filename), applied everywhere by the ledger-backed `uv run task db:migrate`.
- Why: The script stamps `NNNN_slug.sql` and refuses overwrites so per-branch ledgers can't skip or double-apply; editing applied files breaks every other Neon branch.
- Where: `scripts/new_migration.py` (`migration:new`), `scripts/db_migrate.py` (`public.schema_migrations` ledger), Taskfile tasks, `neon.ts` branch policy (per-worktree branches, TTL 7d, production as default branch).
- A conflict looks like: raw SQL applied outside a migration file, a second edit to an applied migration, or hand-numbered `NNNN_` names.

**P6. The security boundary sits at the backend** *(seed 6, re-based to Neon — subject to owner sign-off)*
- Rule: The browser holds only publishable config (`NEXT_PUBLIC_*`) and reaches data purely as the Data API `authenticated` role behind RLS; every privileged read/write is backend-side over direct Postgres (owner role, RLS bypassed) and must scope rows by the JWT-verified `user_id`. Any new browser-writable table (or privilege) gets its scoped RLS policy in a migration first.
- Why: RLS is the browser's *only* gate — e.g. transcripts has no INSERT policy (the browser can't fabricate tutor rows) and `agent_memory` is revoked from every API role — while the backend's authorization comes from `verify_token` → `get_current_user`, never from client-supplied ids. This is the Neon restatement of the old service-role/anon-key split: same trust boundary, different mechanics.
- Where: RLS section + policy comments in `db/migrations/0001` (+`0002`), `services/auth.py` (JWKS verification, backend never mints), `main.py` `get_current_user` + `engine.ensure_profile`, `services/store.py` (SQL whitelist, bound params), `frontend/lib/supabase.ts`.
- A conflict looks like: a route trusting an unverified id, a privileged credential in a `NEXT_PUBLIC_*` var, or a browser-accessible table whose policies aren't pinned.

**P7 (proposed addition, owner decision). One Settings seam, one env-file generator**
- Rule: Every backend env var resolves through `voca.settings.get_settings()`; defaults are declared once in `ENV_DEFAULTS` and shared with `scripts/worktree_env.py` (a drift-guard test fails if either side re-hardcodes); Python never loads dotenv — the Taskfile provides the env file.
- Why: One construction point keeps code, per-Neon-branch generated env files, and tests from diverging (`tests/test_settings.py` pins both sides).
- Where: `src/voca/settings.py`, `tests/test_settings.py`, `scripts/worktree_env.py`, Taskfile `dotenv:` entries.
- A conflict looks like: `os.getenv` outside `settings.py`, or a second defaults list.

**P8 (proposed addition, owner decision). Multi-step writes are autocommit, ordered on purpose**
- Rule: No transactions/Postgres RPCs: multi-step flows are ordered, analyzed-for-partial-state sequences (idempotent, or explicitly 409-guarded), documented in `src/voca/db/AGENTS.md`; changing that policy is an owner decision raised explicitly, never done silently.
- Why: The data layer's partial-failure semantics are predictable by design; an accidental RPC would silently change every flow that depends on non-atomicity.
- Where: `src/voca/db/AGENTS.md` (the contract), `db/user_languages.py::complete_onboarding`, `db/cards.py::apply_fsrs_review`, `main.py::end_session` order.
- A conflict looks like: adding an RPC/"make it atomic" migration without an owner decision line. *(Alternative: keep P8 out of the file and let `db/AGENTS.md` carry it; the principle file would just link it. Owner picks.)*

## How the README is updated

Recommended **Option A (full refresh)** — the whole file is stale, not just the Agent Architecture section (it also claims Supabase, `requirements.txt`/pip, Python 3.12, `models/` + `supabase/` dirs, and a `/sessions/plan` lifecycle). New outline (~100–120 lines):

1. **What Voca is** — one continuous tutor conversation (+TTS) with an agent-driven canvas panel; SRS cards (FSRS); per-language guided onboarding; session-end analyst. No agents/phases invented back.
2. **How it's put together** — 3–4 accurate bullets (backend FastAPI + pydantic-ai on Ollama; Next.js 16 frontend; Neon Lakebase Postgres + Managed Better Auth + Data API) with links: *principles → `ARCHITECTURE.md`*, *how to work in it → `AGENTS.md`*.
3. **Quickstart** — prerequisites (`neon login`, `uv`, Node) + `uv run task dev`; pointer to the AGENTS.md command table instead of restating commands.
4. **Repo map** — short tree with real paths (`src/voca/{agents,db,services}`, `db/migrations/`, `frontend/`, `plans/`, `neon.ts`).

Option B (fallback, smaller): only rewrite the "Agent Architecture" + "Session Lifecycle" sections; leaves the Supabase-era stack/setup/structure stale — not recommended.

## How AGENTS.md gets cross-linked

- Root `AGENTS.md`: one line near the top — *"The architecture principles (durable 'why's, reviewed in code review) live in [`ARCHITECTURE.md`](ARCHITECTURE.md); read it before starting a change. This file is the operational guide (stack, commands, layout) and defers to ARCHITECTURE.md on conflicts of principle."*
- `ARCHITECTURE.md`'s "Relationship" section links back to root `AGENTS.md`, `src/voca/db/AGENTS.md`, `frontend/AGENTS.md`, `src/voca/prompts/README.md`, and `plans/` as decision history.
- While editing root `AGENTS.md` (owner-approved, see decisions): fix the two confirmed rots — the `db/` layout comment (`client.py`/`async_.py`/`run_db` → `engine.py` seam backed by `services/store.py`) and the "Every app user-id column is TEXT" claim → UUID, matching `db/migrations/0001`.
- Module `AGENTS.md` files are **not** rewritten (the issue's out-of-scope note); a one-line link into them is optional if trivial.

## Implementation tasks (for the later docs-only PR)

Branch `feature/architecture-md` off `main`; plan saved as `plans/architecture-principles.md` (repo convention: plans live in `plans/`).

1. **Commit the approved plan** as `plans/architecture-principles.md` (verbatim from the approved issue comment).
2. **Write `ARCHITECTURE.md`**: intro + "How this file is used" (exact wording from the issue) + system paragraph + P1–P6 per the rules above + "Relationship" section. *Verify:* every path named in the doc exists (`ls` spot-check); `grep` the file for `task |env |_PORT|DATABASE_URL` — zero hits (no duplication with AGENTS.md).
3. **Apply owner decisions**: add/skip P7, P8; merge/skip P1b; any rewording the owner makes.
4. **Cross-link + correct root `AGENTS.md`** (link line + the two rot fixes).
5. **README** per Option A (or B if chosen).
6. **Final verification + PR**: `grep -rn "supabase/migrations\|session_planner\|/sessions/plan" README.md AGENTS.md ARCHITECTURE.md src/voca/services/languages.py` → only intentional mentions remain; `uv run task check` (cheap canary — docs-only, must stay green); open PR referencing #31.
   *(Optional, flag-included: fix the `supabase/migrations/` path in the `services/languages.py` docstring — a comment-only change; owner decides. Default: include.)*

## Risks & unknowns

- **Durability depends on review discipline** — CI enforcement is out of scope by the issue, so the file works only if people actually use the "how this file is used" steps; mitigated by keeping the file short (≈150 lines max) and pointing at it from AGENTS.md.
- **Two-doc drift** — principles and AGENTS.md can be edited independently and diverge; the "Relationship" tie-break plus "no commands/env in ARCHITECTURE.md" containment minimizes the surface.
- **P6 is easy to mis-read** — the backend *bypasses* RLS by design while the browser is RLS-gated; the wording must state both halves or a reviewer may "fix" the owner-role connection.
- **"One model lane" vs TTS** — the speech model is a separate lane by design; the principle scopes to LLMs explicitly.

## Estimated effort

**Small** — one documentation PR: ~6 short tasks, no runtime code (optional one-line docstring fix only); roughly half a day including review.

## Decisions the owner must make

1. **Security wording (P6):** approve the Neon restatement (backend owner role bypasses RLS + verified `user_id` filters; browser RLS-gated Data API) instead of the seed's service-role/anon phrasing. *(Recommend: approve — the old vocabulary no longer maps to this stack.)*
2. **Additions:** include **P7** (settings seam)? include **P8** (ordered autocommit writes) or leave it linked to `db/AGENTS.md` only? *(Recommend: include both; P8 keeps the recorded owner decision visible at the architecture level.)*
3. **Merge decision:** fold "the conversation is the record" (P1b) into P1 or keep/omit? *(Recommend: fold into P1 as one sentence.)*
4. **README scope:** full refresh (recommended) vs minimal one-section fix.
5. **Root `AGENTS.md` rot fixes** (db layout comment, TEXT→UUID) — in this PR (recommended) or deferred to a separate docs cleanup?
6. **"A conflict looks like" line** — keep per principle (recommended) or stick to the issue's strict three-part format (rule/why/pointer)?

## Assumptions

- "The item" is GitHub issue #31: this plan rides in a comment on it (GitHub comments can't take file attachments via `gh`, so the full text is in the body; it is far under the 64 KB limit).
- Docs-only PR, so `uv run task check` is an expected-green canary, not the deliverable's gate.
- The implementing agent re-reads the linked files before writing (paths quoted above are as of today's checkout, branch `llefebure/plan-only-task-65d753a16f31`).
- Approval arrives as a reply on the issue; implementation is dispatched separately afterwards.

**Status: plan ready — see "Decisions the owner must make" above for what needs approval.**

