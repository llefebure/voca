"""Persistent per-learner memory for the tutor and post-session agents.

A per-learner notebook (`MEMORY.md` plus longer topic files) lives in Postgres
via pydantic-ai-harness's `Memory` capability on top of `PostgresMemoryStore`
(an asyncpg pool against the Neon Lakebase Postgres branch). Scope is
`namespace = {user_id}/{language}` with `agent_name='main'`, i.e. paths like
`{user_id}/es/main/MEMORY.md` — one notebook per learner per language, shared
by both agents. The tutor is READ-ONLY (`HIDE_WRITE_TOOLS`
removes `write_memory`/`delete_memory` structurally); the analyst consolidates
the session into the notebook at `/sessions/end` and is the only writer.

The pool lives in `voca.services.store` (owned by the FastAPI lifespan);
this module keeps only the resolved `PostgresMemoryStore`. A missing/unreachable
DATABASE_URL degrades memory to per-process (`InMemoryMemoryStore` per
`resolve_memory_store` call) so agents keep working — offline tests and
no-DB dev runs need no Postgres.
"""

import logging

from pydantic_ai.capabilities import PrepareTools
from pydantic_ai_harness.memory import InMemoryMemoryStore, MemoryStore, PostgresMemoryStore

from voca.services import store
from voca.services.languages import DEFAULT_LANGUAGE

logger = logging.getLogger(__name__)

# The table (and its derived `{table}_operations` / `{table}_versions` /
# `{table}_metadata` companions) pre-created by a proper migration —
# the store's runtime self-heal DDL is then a no-op. Asserted against the
# migration by tests/test_memory.py (drift guard).
MEMORY_TABLE = "agent_memory"

# The tutor/analyst capabilities resolve the SQL connection from the data
# layer's pool (opened once at lifespan startup). The name stays constant for
# the degraded-mode warning and tests.
DATABASE_URL_ENV = "DATABASE_URL"

_store: PostgresMemoryStore | None = None
"""The configured Postgres-backed store, or None (per-process fallback)."""


async def startup_tutor_memory() -> None:
    """Open the data-layer pool + Postgres-backed memory store (lifespan startup).

    Missing/unreachable config never fails the app: memory degrades to the
    per-process fallback and agents keep working without it.
    """
    global _store
    _store = None
    try:
        await store.init_pool()
        _store = PostgresMemoryStore(pool=store.pool(), table=MEMORY_TABLE)
    except Exception:
        logger.warning(
            "%s is not set or unreachable — agent memory degrades to per-process storage "
            "(no persistence across restarts)",
            DATABASE_URL_ENV,
            exc_info=True,
        )
        return
    logger.info("agent memory store ready (table=%s)", MEMORY_TABLE)


async def shutdown_tutor_memory() -> None:
    """Release the store; the lifespan closes the shared pool itself."""
    global _store
    _store = None


def resolve_memory_store(ctx) -> MemoryStore:
    """Per-run `Memory(store_resolver=…)`: the configured store, else a fresh
    per-process in-memory store (offline tests, pool-less dev runs)."""
    if _store is not None:
        return _store
    return InMemoryMemoryStore()


def memory_namespace(user_id: str, language: str | None) -> str:
    """The notebook scope for a learner's language: `{user_id}/{language}`.

    Never exposed as a tool argument — resolved in code from the request's
    authenticated user and the session's language, so the model cannot address
    another learner's scope. A missing language falls back to the default
    target language; an empty user id raises (the namespace is the isolation
    boundary, so scope resolution must never quietly proceed without it).
    """
    if not user_id:
        raise ValueError("memory namespace needs the authenticated user id")
    return f"{user_id}/{language or DEFAULT_LANGUAGE}"


def tutor_memory_namespace(ctx) -> str:
    """The tutor's namespace resolver: the session's language is pinned to the
    profile (`main.fetch_effective_profile`), so `user_profile.target_language`
    is the same language the whole session speaks."""
    profile = ctx.deps.get("user_profile") or {}
    return memory_namespace(ctx.deps.get("user_id", ""), profile.get("target_language"))


def analyst_memory_namespace(ctx) -> str:
    """The analyst's namespace resolver: same scope, different deps shape."""
    return memory_namespace(ctx.deps.get("user_id", ""), ctx.deps.get("target_language"))


# The tutor's write filter, as a core capability: `write_memory`/`delete_memory`
# never reach the model's toolset, while `read_memory`/`search_memory` (and any
# other capability's tools, e.g. the panel's) pass through untouched — structurally
# enforced read-only, no prompt-only trust.
def _hide_write_tools(_ctx, tool_defs) -> list:
    hidden = {"write_memory", "delete_memory"}
    return [td for td in tool_defs if td.name not in hidden]


HIDE_WRITE_TOOLS = PrepareTools(_hide_write_tools)
