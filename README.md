# Voca

Voca is an AI-powered language learning app. The interface is English; the language you're
learning is user-selectable (Spanish and French today). One continuous tutor conversation is the
whole experience — streamed, with speech — and whenever structured content helps, the tutor pops a
canvas panel beside the chat. Review cards (FSRS scheduling) are harvested at session end, and a
per-learner memory notebook carries your goals, interests, and level across conversations.

## What's in it

- **One tutor conversation per session** — replies stream token by token; TTS reads them aloud.
  Structured content (vocab, grammar, drills) arrives as tool-driven canvas panels, not menus or
  phase machines.
- **Per-language guided onboarding** — each language you pick starts its own guided conversation
  (goals, interests, level) with the onboarding agent, which seeds the memory notebook.
- **SRS review** — the session-end analyst grades recall against the FSRS rubric, harvests new
  cards, and writes a recap; the due cards resurface in conversation.
- **Memory over forms** — learner details are inferred from the conversation into the memory
  notebook; you're never asked to fill one in.

## How it's put together

- **Backend** — Python + FastAPI + `pydantic-ai`, served by uvicorn; every agent runs on a single
  LLM lane (direct Ollama Cloud, OpenAI-compatible). Chat streams over SSE; TTS is browser-side
  `phonon-tts`, not an Ollama speech model. Start in `src/voca/main.py`; agents in `src/voca/agents/`.
- **Frontend** — Next.js (App Router), Tailwind v4, Base UI + shadcn primitives. The chat page,
  canvas panel, and voice picker live in `frontend/app/` and `frontend/components/`.
- **Data** — Postgres on Neon with Managed Better Auth (Neon Auth) for identity. The backend talks
  to Postgres directly over an asyncpg pool (JWT-verified user scoping); the browser reaches data
  only through Neon's Data API, gated by row-level security.
- **Principles** — the durable "why"s behind these choices, and the list reviewers check changes
  against, live in [`ARCHITECTURE.md`](ARCHITECTURE.md). How to actually work in this repo
  (commands, env, conventions) is [`AGENTS.md`](AGENTS.md).

## Quickstart

Prerequisites: [`uv`](https://docs.astral.sh/uv/), Node.js, and the `neon` CLI installed and
signed in (`neon login`). Then:

```bash
uv run task dev
```

That syncs the Neon branch, applies migrations, ensures a dev login, and serves the backend on
:8000 and the frontend on :3000. The full command table (tests, migrations, worktrees, e2e) is in
[`AGENTS.md`](AGENTS.md) — it is the source of truth for how to run things here.

Real LLM use needs an Ollama Cloud API key: put `OLLAMA_API_KEY` in the gitignored
`src/voca/.env` once per checkout/worktree (`env:sync` preserves it on later runs). Offline tests
and frontend work do not need it; `uv run task test:all` does.

## Deploy

`vercel.json` deploys one Vercel project with two services: the public Next.js `frontend` and
the private FastAPI `backend`, connected by the frontend's `BACKEND_URL` service binding. The
browser only calls the Next origin — `/api/backend/*` plus the chat/TTS route handlers — and the
Next server forwards to FastAPI internally. Link the project, set the env vars listed in
[`AGENTS.md`](AGENTS.md) (Development for `vercel dev`, plus Preview/Production), then
deploy. With the project linked, `uv run task production:deploy` runs the production
migrations, seeds the production TTS bucket, and deploys to Vercel production. Locally,
`vercel dev` runs both services with the binding injected.

## Repo map

```text
.
├── ARCHITECTURE.md      # architecture principles — read before starting a change
├── AGENTS.md            # operational guide: stack, commands, env, conventions
├── neon.ts              # Neon infra-as-code: auth + Data API on every branch
├── src/voca/            # backend (Python, FastAPI + pydantic-ai)
│   ├── main.py          # FastAPI app: /chat (SSE), /sessions/*, /translate
│   ├── agents/          # tutor, onboarding, post-session analyst agents
│   ├── db/              # data-access layer: engine seam + per-table modules
│   ├── services/        # llm, auth (JWT/JWKS), srs (FSRS), languages, memory, panel_content
│   └── prompts/         # markdown prompt files (README inside)
├── db/migrations/       # Neon schema, append-only (NNNN_name.sql, ledger-backed)
├── scripts/             # migration + dev tooling (migrate, env sync, seed)
├── tests/               # pytest suite (offline + deterministic by default)
├── frontend/            # Next.js app (App Router)
│   ├── app/             # pages + /api proxies (chat, tts)
│   ├── components/      # canvas panel, chat primitives, UI kit
│   ├── lib/             # api, languages + voices, panel events, Neon client
│   └── tests/           # Vitest + RTL (offline); Playwright smoke in e2e/
└── plans/               # decision history: one plan document per change
```
