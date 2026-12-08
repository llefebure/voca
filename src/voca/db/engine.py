"""The `voca.db` engine seam: every table query resolves here.

Backed by `services.store` — the fluent asyncpg client over Neon Lakebase
Postgres (DirectPostgres + Managed Better Auth took the place of supabase-py;
connection strings and JWT verification live in `voca.settings` /
`voca.services.auth`). This seam replaced the old lazy supabase `client.py` +
`async_.run_db` pair: queries are natively async (no to-thread hop).

The per-table modules resolve `engine.table(...)` at call time, so tests
inject the offline fake by patching THIS module's members (the `fake_store`
fixture in `tests/conftest.py`) — one seam for the whole package.
"""

from __future__ import annotations

from typing import Any

from voca.services import store


def table(name: str) -> Any:
    """Start one fluent query (`engine.table("cards").select(...)`). Patchable."""
    return store.table(name)


async def ensure_profile(user_id: str) -> None:
    """Guarantee the FK anchor profile row — called at JWT-verification time."""
    await store.ensure_profile(user_id)


async def init_pool() -> None:
    """Open the process-wide pool (the lifespan resolves it once)."""
    await store.init_pool()


async def close_pool() -> None:
    """Close the pool (the lifespan owns this at shutdown)."""
    await store.close_pool()
