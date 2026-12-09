# Voca — agent guide

AI-powered language learning app (interface English; target language selectable — Spanish and French today): one continuous tutor conversation (streaming chat + TTS) with a canvas panel the tutor drives via a tool, SRS review cards (FSRS), a session-end analyst, Postgres on Neon (Lakebase Postgres + Neon Auth).

The architecture principles (durable "why"s, reviewed in code review) live in [`ARCHITECTURE.md`](ARCHITECTURE.md); read it before starting a change. This file is the operational guide (stack, commands, layout) and defers to ARCHITECTURE.md on conflicts of principle.

## Stack

- **Backend** `src/voca/` — Python 3.14, FastAPI + `pydantic-ai`, served by uvicorn. LLM runs on **Ollama Cloud** (direct OpenAI-compatible `/v1` API), authenticated by `OLLAMA_API_KEY`; one model lane: every agent — the streaming tutor included — is `gemma4:31b` via `LLM_MODEL`. One conversation per session, no phase machine: the tutor converses and calls `show_panel`/`hide_panel` (`agents/tutor_agent.py`) whenever structured content helps — the UI pops a canvas panel next to the chat (split view). Panel content is one markdown string (`show_panel(title, markdown)`); `services/panel_content.py` escape-decodes gemma's tool-arg strings, and `fetch_current_panel` replays the transcript so the agent sees its current panel in every turn's prompt. `/chat` streams SSE frames `{type: "delta"|"status"|"event", ...}` — panel events are typed data parts on the frontend and persist in `transcripts.payload` for restore (panel state replays from payload rows, not a session column). Onboarding is per-language: the sidebar picker lists onboarded languages (`user_languages.onboarded_at`) plus an "Add new language…" entry that routes to `/onboarding`, whose picker offers the supported languages not yet onboarded — first run and add-flow share that page. Each pick gets its own guided conversation with the onboarding agent (`agents/onboarding_agent.py`, sessions with `kind='onboarding'`), which proactively covers goals/interests and seeds the memory notebook before `finish_onboarding` concludes it; a bail-out via `/sessions/end` finalizes too. Completion stamps `user_languages.onboarded_at` and moves `profiles.target_language` (the pointer only ever moves at completion — an abandoned pick strands nobody); `profiles.onboarded_at` stays the global first-onboarding marker for chat gating. At session end the analyst (`agents/post_session_agent.py`) applies the FSRS rubric (recall woven into the outcome definitions; `services/srs.py` `VOCA_RATING_MAP`), harvests new cards, and writes the recap. Target language lives in `profiles.target_language`; learner details (interests, approximate level, aims) are never stored in a form — they are inferred from the conversation itself via the per-learner memory notebook (`services/memory.py`, written by the onboarding agent and the post-session analyst). The supported-language list is DB-canonical: the `public.language_code` domain in the baseline migration — the app maps (`services/languages.ts`, `lib/languages.ts`) must mirror it (drift-guarded); adding a language = one ALTER DOMAIN migration + entries in both maps. Speech is browser-side: `phonon-tts` runs in every tab (`lib/phonon-tts.ts` — one per-language singleton, `device: 'auto'`, `lang` is the loader's required normalization option), streaming the three gated checkpoint files from a private, branch-scoped Neon Object Storage bucket through the backend's `/tts/assets` routes (cookie-gated: `/api/tts-gate` mints a short-lived HttpOnly `voca_tts` cookie from the existing verified JWT; `/api/tts-assets` turns the cookie back into `Authorization`); voices stay public on Hugging Face (`lib/voice-file-ids.ts` resolve URLs, lazily fetched). The bucket is filled by `uv run task tts-assets:seed` (shells out to the machine's cached `hf` CLI auth; idempotent). The voice is user-pickable per language in the chat top bar's voice dropdown (beside "New session"; picking a voice previews it with a canned intro line — voice catalog + preview lines in `lib/languages.ts`, pick persisted in `lib/voice-pref.ts` → localStorage).
- **Frontend** `frontend/` — Next.js 16 (App Router), Tailwind v4, shadcn **base-nova** style on **Base UI** (`@base-ui/react`, *not* Radix; `toast` from `ui/toast`, `cn` from the `cn` package). Components come from the shadcn CLI — never hand-roll a `components/ui/` primitive. Next 16 differs from older knowledge: read the warning in `frontend/AGENTS.md` and its docs under `frontend/node_modules/next/dist/docs/` before writing Next code.
- **DB/Auth** — Neon (project linked via `.neon`, config as code in `neon.ts`: `auth: true, dataApi: true`). **Managed Better Auth (Neon Auth)** holds identity in `neon_auth.user`; `profiles` rows are created lazily — the backend's `engine.ensure_profile` upserts at JWT-verification time and a self-insert RLS policy lets the Data API path do the same (no trigger: triggers cannot attach to `neon_auth.user`, see `db/migrations/0002`). The backend connects **directly** to Postgres (asyncpg pool — `services/store.py`, a small fluent query client; per-user authorization comes from JWT-verified `user_id` filters) and verifies the browser's JWT locally against the branch JWKS (`services/auth.py`, env `NEON_AUTH_JWKS_URL`). The **browser** talks to Neon's PostgREST-compatible Data API via `@neon/neon-js` (`lib/neon.ts`, base URL `NEXT_PUBLIC_NEON_URL`) as the `authenticated` role — per-row access is the RLS policies in `db/migrations/` (`auth.user_id()` = the JWT `sub`). Postgres tables: `profiles` (identity; `target_language` NULL until the post-signup pick — the pointer doubles as the marker, `onboarded_at` = the guided onboarding conversation concluded; created lazily, see `db/migrations/0002`), `sessions` (+`recap`, `kind` distinguishes the 'onboarding' conversation from 'tutor' sessions), `transcripts` (+`payload` — panel events replay from here), `cards` (FSRS state in `fsrs_data`, `next_review`), `card_reviews`, `user_languages` (per-language `last_practiced_at` stamps + `onboarded_at`), `agent_memory` (backend-only; RLS with no policies). **Every app user-id column is UUID** (matching `neon_auth.user` ids) and FKs to `neon_auth.user(id)`. Migrations live in `db/migrations/` (`NNNN_snake_name.sql`, applied by `scripts/db_migrate.py` via `uv run task db:migrate`) and are created only via `uv run task migration:new -- <snake_case_name>` (never hand-type filenames). Neon branches: the **shared `dev` branch** for the main checkout (`uv run task dev-branch:reset` rebuilds it), one **per-worktree branch** named after the git branch (created/pinned by `scripts/worktree_env.py sync`, TTL `7d` from `neon.ts`'s branch policy, deleted by `worktree:remove`); `production` is the linked default branch and gets migrations via `db:migrate` on it.
- **SRS** — `services/srs.py` wraps the `fsrs` package (`Scheduler.review_card(card, rating, when) -> (Card, ReviewLog)`); rating map in `VOCA_RATING_MAP`.

## Commands (Taskfile, run with `uv run task <name>`)

```bash
uv run task dev          # env:sync (pin/pull the Neon branch) + db:migrate + ensure the test login, then backend (uvicorn, :8000) + frontend (next dev, :3000)
uv run task env:sync     # neon checkout <git branch> + env pull into src/voca/.env, frontend/.env.local, .worktree.env (run inside any checkout; idempotent)
uv run task db:migrate   # apply db/migrations/*.sql to the pinned Neon branch (ledger-backed, safe to re-run)
uv run task production:migrate  # apply pending migrations to the production Neon branch (pin+restore)
uv run task production:deploy   # full prod deploy: production:migrate + TTS bucket seed + vercel deploy --prod
uv run task dev-branch:reset  # rebuild the shared dev Neon branch from production (checkout dev --create, migrate, seed, print info)
uv run task backend      # backend only          uv run task frontend   # frontend only
uv run task test         # pytest, fully offline/deterministic (mocked store + JWT verifier, pydantic-ai TestModel). No network, Ollama Cloud, or Neon needed.
uv run task test:all     # also runs live-LLM integration tests (marker `integration`; needs OLLAMA_API_KEY + live Ollama Cloud access)
uv run task tidy         # ruff lint --fix + format (backend)
uv run task check:frontend  # frontend gate: typecheck + lint + unit tests (Vitest, offline, neon client mocked)
uv run task test:e2e     # Playwright browser smoke — NOT part of the gate; needs `uv run task dev` up. CANONICAL (and only supported) invocation: don't run `npx playwright test` directly — extra args pass through, e.g. `uv run task test:e2e -- -g progress` or `-- --ui`
uv run task check        # every automated gate: test + lint + check:frontend
```

Env: `src/voca/.env` (`DATABASE_URL` pooled + `DATABASE_URL_UNPOOLED` direct — Neon Lakebase Postgres, `NEON_AUTH_BASE_URL`, `NEON_AUTH_JWKS_URL` (JWT verification), `NEON_DATA_API_URL`, `NEON_URL` (node seeder), `LLM_BASE_URL` (default `https://ollama.com/v1`), `LLM_MODEL` (default `gemma4:31b`), `LOGFIRE_SERVICE_NAME` — read via pydantic-settings) and `frontend/.env.local` (`NEXT_PUBLIC_NEON_URL`, `NEXT_PUBLIC_BACKEND_URL`) — generated per Neon branch by `scripts/worktree_env.py sync`. `OLLAMA_API_KEY` is a local gitignored backend secret: env sync preserves it but never fetches or prints it, so a new worktree needs the developer to supply it once. Custom `LLM_*` lines are preserved too, which means existing checkouts must update/remove stale local `LLM_BASE_URL`/`LLM_MODEL` values during rollout rather than expecting sync to overwrite them. The `neon` CLI must be installed and signed in (`neon login`); secrets live in the gitignored env files only.

## Layout

```
src/voca/
  main.py            # FastAPI app: /health, /chat (SSE), /sessions/*, /translate, /ollama/health
  agents/            # pydantic-ai agents: tutor_agent (chat + show_panel/hide_panel tools),
                     # post_session_agent (/sessions/end: FSRS rubric, new cards, recap)
  db/                # data-access layer: engine.py (the one query seam, backed by
                     # services/store.py's fluent asyncpg client) and per-table query
                     # modules (profiles/sessions/transcripts/cards/user_languages);
                     # multi-step writes are autocommit by decision, ordering documented
                     # in the db package's AGENTS.md
  services/          # llm.py (one model lane), panel_content.py (markdown + escape decode),
                     # languages.py, srs.py, auth.py (JWKS JWT verification) — data access lives in ../db
frontend/
  app/page.tsx       # chat (the main page): one conversation + canvas (split view while a panel
                     # shows; collapsed panel records in the thread); app/api/chat/route.ts proxies
                     # /chat into AI-SDK data parts; app/api/backend/[...path] is the allowlisted
                     # browser→FastAPI proxy; app/api/tts-gate + app/api/tts-assets/[...key]
                     # (speech: session cookie minter + same-origin asset proxy)
  components/panel/  # panel canvas (split view), panel records — markdown rendering
  components/ui/     # shadcn base-nova primitives (Base UI); chat primitives: message, bubble, message-scroller
  lib/               # panel-events.ts (typed stream payloads + panel types),
                     # languages.ts (language map + per-language default voice),
                     # voice-file-ids.ts + phonon-tts.ts + tts-session.ts (browser speech),
                     # api.ts (browser base: /api/backend), backend-url.ts (server:
                     # Vercel binding BACKEND_URL → NEXT_PUBLIC_BACKEND_URL → localhost),
                     # neon.ts (native Neon client), use-speech.ts
db/migrations/       # Neon schema (NNNN_name.sql, ledger in public.schema_migrations)
neon.ts              # Neon infra-as-code: auth + dataApi + the tts-assets bucket on every
                     # branch, 7d TTL for new non-default branches
tests/               # pytest suite (offline by default)
frontend/tests/      # Vitest + RTL suite (offline: neon client + backend fetch mocked in
                     # tests/helpers/); pages-smoke.test.tsx smoke-renders every route;
                     # frontend/e2e/ # Playwright browser smoke (auth.setup.mjs seeds the test user,
                     # smoke.spec.mjs visits each route and fails on uncaught page errors)
```

## Deployment (Vercel Services)

`vercel.json` deploys one project with two services: `frontend` (Next.js, the public catch-all
rewrite) and `backend` (FastAPI, `app.py` → `src/voca/main.py`, **no public rewrite**). The
frontend service declares the `BACKEND_URL` service binding; every server-side call to FastAPI
(the `/api/chat`, `/api/tts-*`, and `/api/backend/[...path]` route handlers) resolves that binding
through `frontend/lib/backend-url.ts`. The browser never calls FastAPI directly: `lib/api.ts`
points at same-origin `/api/backend`, whose allowlist forwards the app's JSON endpoints. Do not
set `BACKEND_URL` yourself — Vercel injects it at runtime in functions only.

`vercel dev --local` runs both services with the binding; a linked `vercel dev` also pulls the
project's Development env. The backend needs `DATABASE_URL`, `NEON_AUTH_JWKS_URL`,
`NEON_AUTH_BASE_URL`, `NEON_DATA_API_URL`, `OLLAMA_API_KEY`, and the bucket `AWS_*` vars; the
frontend needs `NEXT_PUBLIC_NEON_URL` (all set as Vercel project env, never committed).

Two branch-scoped Neon settings are easy to miss on a new production branch:
- **Auth trusted domains** — a fresh branch has none, so browser sign-in fails with
  `Invalid origin`. Add each deployed origin: `neon neon-auth domain add
  https://<deployment-domain> --branch production` (localhost ports are pre-approved).
- **The TTS bucket** — objects are branch-scoped like the database. Provision with
  `neon config apply --branch production --no-env-pull`, then seed that branch's
  `voca-tts-assets` (pull its env with `neon env pull --branch production --file
  .env.neon-scratch` and run `scripts/tts_assets.py` with that env; the scratch file
  is gitignored).

With the project linked and env vars/trusted domains configured, the repeatable
production deploy is one command: `uv run task production:deploy` (migrations →
idempotent TTS bucket seed → `vercel deploy --prod`).

## Conventions

- Backend imports are package-absolute (`from voca.services.srs import …`); serve with `uv run task backend` (the Taskfile's `dotenv:` entries provide the backend env from `src/voca/.env` — Python never loads dotenv itself, so a bare `uv run uvicorn voca.main:app` needs those vars exported first).
- **Module docs go in a nested `AGENTS.md`** — a module whose layout, policy, or non-obvious behavior would otherwise need a prose tour for a coding agent gets its own `AGENTS.md` sitting next to the code (first instance: `src/voca/db/AGENTS.md` — module map, async discipline, and the multi-step-write contract). They are optional per module — plain directories stay plain — but when you add or meaningfully grow a package with such content, put it in an `AGENTS.md` there instead of packing `__init__.py` docstrings (keep those to a one-line pointer), and keep the two in sync when the documented behavior changes.
- `/chat` is SSE: each event is a single-line JSON `{type: "delta"|"error"|"done", …}` on `data:`.
- Frontend talks to the backend through `lib/api.ts` constants (language names + default voices in `lib/languages.ts`); auth = Neon Auth JWT in `Authorization: Bearer` (verified against the branch JWKS) — speech assets additionally ride a same-origin HttpOnly `voca_tts` cookie the `/api/tts-gate` route mints from that same verified JWT.
- After backend or frontend changes: run `uv run task test`, `uv run ruff check .`, and `uv run task check:frontend` — **fix breakage before claiming done**. Frontend pages have jsdom smoke tests precisely because typecheck/eslint miss runtime UI breakage (provider misuse, hydration/undefined-data crashes); when adding a page or component, extend `frontend/tests/` (see `frontend/tests/helpers/neon-mock.ts` for the canned-data pattern).
- When touching something only the real browser catches (hydration, real Neon wiring), also run the browser smoke via `uv run task test:e2e` with `uv run task dev` up — always through the task, never bare `npx playwright test` (the task is what exports the seeder's env). The E2E suite self-seeds its test user (`test@test.com` / `testtest`, SEED_EMAIL/SEED_PASSWORD overridable) onto the pinned Neon branch — and every `uv run task dev` re-ensures that same login first (via `ensure-dev-user`), so it always works on a fresh branch.
- Plan documents live in `plans/` (e.g. `plans/<short-name>.md`), never at the repo root — one file per plan, same filename across revisions.
- Do the work on a dedicated feature branch cut from `main` (e.g. `feature/<short-name>`, or `fix/<short-name>` for bug fixes); do not commit directly to `main`.
- **Kill background services you started before finishing.** Any agent session that starts dev servers (`uv run task dev` / `backend` / `frontend` / a `test:e2e` run that spawns them) must stop them when the work is done: `uv run task stop-all`. Ports 3000/8000 (11xxx in worktrees) must be free afterwards — the person runs `uv run task dev` themselves, and blocked ports are exactly what they hit otherwise. Neon is hosted: there is no local stack to stop and nothing to leave running.

## Parallel agents in git worktrees (Neon branch mode)

Neon branches are copy-on-write clones of the linked project: every git
worktree/branch gets its own Neon database branch (`worktree-<git-branch>`) —
own data, own Auth (better-auth users and sessions live in `neon_auth`), own
Data API, own connection strings. No data or auth collisions across parallel
agents; branches cost storage only and expire after 7 days (`neon.ts`).

- `uv run task worktree:new -- feature/<short-name>` — creates `.worktrees/<name>` (from `main`), installs deps, checks out/creates its Neon database branch, writes per-worktree env files (`src/voca/.env`, `frontend/.env.local`, `.worktree.env` with the worktree's ports + `NEON_BRANCH`). Fill the new branch's TTS bucket once: `uv run task tts-assets:seed`.
- `uv run task worktree:remove -- <short-name>` — **deletes the worktree's Neon branch**, then removes the dir; leftover branches: `neon branches list` + `neon branches delete <name> --yes`.
- Inside a worktree run the same tasks (`uv run task dev`, `test`, `check`, `test:e2e`) — dev-server ports (frontend 11xxx, backend 11xxx by default; overridable via `.worktree.env`) and the Neon branch resolve per worktree.
- `uv run task env:sync` re-pins + re-pulls the checkout's Neon branch (run on every dev start; after creating a branch it is idempotent, a branch switch re-syncs env before servers boot).
- `neon status --json` shows the pinned branch; the main checkout pins the shared `dev` branch (`uv run task dev-branch:reset` rebuilds it from production: checkout, migrate, seed).
- Legacy pre-Neon local stacks: stop them with the CLI that created them; this
  repo no longer starts any local database stack.
