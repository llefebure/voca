# Agent memory — tutor reads, session reviewer writes (implemented)

## Summary

Give both Voca agents a persistent, per-learner notebook via the official
**`pydantic-ai-harness`** `Memory` capability backed by **`PostgresMemoryStore`**
(an asyncpg pool against the local Supabase Postgres). Write access is split by role:

- **Tutor agent: read-only memory.** It sees an injected snapshot of the notebook
  every turn and can `read_memory`/`search_memory` on demand, but
  `write_memory`/`delete_memory` are removed from its toolset (core `PrepareTools`
  filter). It is prompted to *use* the notes but never claim to save anything —
  memory updates happen after the session.
- **Post-session analyst: read + write memory.** At `/sessions/end` it consolidates
  the session transcript into the notebook — updating/correcting interests, level
  observations, grammar strengths/weaknesses — always **in English**, updating
  stale entries instead of duplicating. It is the only agent that writes.

The memory tables the store would otherwise auto-create are pre-created by a proper
Supabase migration (the store's runtime self-heal DDL then runs as a no-op), keeping
all table creation standardized in `supabase/migrations/`.

Decisions from planning chat: **namespace = per user + language**
(`{user_id}/{language}`) shared by tutor and analyst (one notebook per learner per
language), **harness 0.79.0** (upgrades pydantic-ai to 2.79.0 app-wide, since each
harness 0.x release pins its exact `pydantic-ai-slim`).

## Scope & data model

- Scope (both agents): `namespace = f"{user_id}/{language}"` — tutor resolves from
  `ctx.deps['user_profile']['target_language']` (pinned to the session's language by
  `fetch_effective_profile`), analyst from `ctx.deps['target_language']`;
  `agent_name='main'` → paths like `{user_id}/es/main/MEMORY.md`. One notebook per
  learner per language, written only by the analyst.
- Migration `supabase/migrations/20261205092022_add_agent_memory.sql`, transcribed
  exactly from the installed `pydantic_ai_harness/memory/_postgres.py`
  `_ensure_schema()` DDL (harness 0.79.0 adds a `write_metadata JSONB` column):
  `agent_memory`, `agent_memory_operations`, sequence `agent_memory_versions`,
  `agent_memory_metadata` + seed row, and `agent_memory_path_idx ON (path COLLATE "C")`.
  `ENABLE ROW LEVEL SECURITY` on all three tables with **no policies** (+ `REVOKE`
  from anon/authenticated/service_role): memory is backend-direct-only (the
  `postgres` role owns the tables and bypasses RLS).
- No changes to existing tables; `user_languages` keeps its role — memory
  supplements it with richer narrative notes.

## Implementation

- New `src/voca/services/memory.py`: `startup_tutor_memory()` / `shutdown_tutor_memory()`
  (pool lifecycle, `search_path=public` server setting), `resolve_memory_store(ctx)`
  (configured store, else a fresh per-process `InMemoryMemoryStore`),
  `memory_namespace` + the two per-agent resolvers, the `MEMORY_TABLE` constant
  (asserted on by the migration drift-guard test), and `HIDE_WRITE_TOOLS` (core
  `PrepareTools` dropping exactly `write_memory`/`delete_memory`).
- `tutor_agent`: `capabilities=[Memory(store_resolver=…, namespace=…, guidance=''),
  HIDE_WRITE_TOOLS]` — the harness's default guidance tells the model to save things
  proactively, so it is replaced by the read-only MEMORY block in `tutor_system_prompt`.
- `post_session_agent`: `capabilities=[Memory(…)]` (all four tools) + the
  `MEMORY_CONSOLIDATION` instructions block (and within it: `MEMORY.md`
  maintains a rolling `## Recent Conversations` paragraph — replaced in place via
  `old_text` after every session, never a growing log).
- `main.py`: FastAPI `lifespan` owning the pool.
- Env plumbing: `scripts/worktree_env.py` writes `SUPABASE_DB_URL` from the stack
  env's `DB_URL`; `AGENTS.md` documents it.

## Verification (all done on the implementing branch)

- Gates: `uv run task test` (114 offline), `uv run ruff check .`,
  `uv run task check:frontend` (54), `uv run task test:all` (120 incl. live-LLM
  integration on the 2.79.0 Ollama lane).
- Live smoke (`uv run task dev`): migration pre-creates the tables before any chat
  (store self-heal a verified no-op); a chat revealing an interest + a grammar slip
  and a panel request → NO memory rows mid-session (no writes, panel tool works on
  2.79); `/sessions/end` → the analyst wrote
  `{user_id}/es/main/MEMORY.md` = `- Interested in Gothic architecture.` (English);
  the next session's tutor answers from the injected notes; no writes mid-chat-2.
- Store-level checks: write/read/search/delete through `PostgresMemoryStore` against
  the migrated schema; Data API access denied (`permission denied for table …`).
- `tests/test_integration_llm.py` had a stale `panel["blocks"]` assertion from the
  pre-canvas era (fixed to the `title`+`markdown` contract on this branch).

## Known limitations / later

- gemma's streaming tool-leak capture stays scoped to panel tools; a leaked
  `write_memory` call from the tutor would render as plain text and
  `execute_leaked` ignores unknown tool names — accepted, monitor live.
- Memory is model-written content re-entering future prompts (injection surface);
  confined to one tenant's namespace, English-only policy, only session-level
  writes. `ArtifactScanner` is possible later hardening.
- No UI exposure of memory; no `write_metadata`; future: per-topic memory files,
  a memory viewer.
