-- Persistent agent memory (pydantic-ai-harness `Memory` + `PostgresMemoryStore`).
--
-- One notebook per learner per language: scope path `{user_id}/{language}/main/<file>`
-- (namespace resolved in `src/voca/services/memory.py`, `agent_name='main'`). The
-- tutor agent reads (read_memory/search_memory + injected snapshot); the
-- post-session analyst is the only writer (write_memory/delete_memory at
-- /sessions/end), updating stale entries instead of duplicating.
--
-- The store keeps its files as row paths inside one pool-managed table instead of
-- one row per note; `MEMORY.md` is the main notebook, extra topic files are other
-- paths under the same scope prefix.

-- Transcribed from pydantic-ai-harness 0.79.0 `PostgresMemoryStore._ensure_schema()`
-- (memory/_postgres.py): the store's runtime self-heal runs as a no-op against this
-- baseline. If a future harness release adds objects/columns, its self-heal DDL
-- repairs the gap for its own sake — but transcribe it back INTO a migration, so
-- table creation stays standardized in supabase/migrations/.

CREATE TABLE public.agent_memory (
    path TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    version BIGINT NOT NULL DEFAULT 1,
    last_operation_id TEXT,
    write_metadata JSONB
);

-- Built on the empty migration-time table, so no CONCURRENTLY is needed here.
CREATE INDEX agent_memory_path_idx ON public.agent_memory (path COLLATE "C");

-- Optimistic-compare-and-swap receipts: `write_memory` retries and replays are
-- idempotent per (run, tool call) without double-appending.
CREATE TABLE public.agent_memory_operations (
    id TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    version TEXT,
    existed BOOLEAN NOT NULL,
    completed BOOLEAN NOT NULL
);

CREATE SEQUENCE public.agent_memory_versions MINVALUE 0 START 0;

CREATE TABLE public.agent_memory_metadata (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    versions_initialized BOOLEAN NOT NULL
);

INSERT INTO public.agent_memory_metadata (id, versions_initialized)
VALUES (TRUE, TRUE) ON CONFLICT (id) DO NOTHING;

-- Memory is backend-only: the harness store talks to Postgres directly as the
-- `postgres` role (which owns these tables and bypasses RLS). RLS with no
-- policies denies every other role all row access, and the Data API (anon /
-- authenticated) has no row source here at all.
ALTER TABLE public.agent_memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_memory_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_memory_metadata ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.agent_memory FROM anon, authenticated, service_role;
REVOKE ALL ON public.agent_memory_operations FROM anon, authenticated, service_role;
REVOKE ALL ON public.agent_memory_metadata FROM anon, authenticated, service_role;
