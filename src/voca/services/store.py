"""The Voca data layer: a small fluent query client over Neon (Lakebase Postgres).

This replaces the Supabase-era PostgREST client with direct Postgres access,
keeping the call shapes `voca.main` already uses (`table("x").select(...).eq(...)`
plus insert/upsert/update, order/limit/range, single/maybe_single) so the
endpoints read the same and the offline test fake (`tests/conftest.py`) can
mock the identical surface. SQL lives here, per (table, operation), against a
column whitelist: the app only ever runs its own known shapes, and every
value is a bound parameter.

- `init_pool()` opens an asyncpg pool from `DATABASE_URL_UNPOOLED` (a
  long-lived backend wants direct connections; prepared statements enabled),
  falling back to the pooled `DATABASE_URL` with statement caching disabled
  if the direct endpoint refuses. Neon's scale-to-zero wakes on connect, so
  this survives cold computes either way.
- Rows come back as plain dicts like PostgREST returned (`timestamptz` → ISO
  strings — the old client's wire format — and JSONB → objects; the fsrs and
  transcript-panel code depends on both).
- `.single()` raises `SingleRowError` on zero rows (mirrors PostgREST's
  "exactly one"; `.maybe_single()` stays None-safe).
- The memory store (`services/memory.py`) reuses this module's pool: one
  connection budget per backend process.

RLS note: this pool connects as the database owner, so Postgres RLS does not
apply — per-user authorization comes from the JWT-verified `user_id` filters
callers pass, exactly as the old service-role PostgREST client behaved. The
browser talks to the Data API as `authenticated`, where the migration's
policies gate it.
"""

from __future__ import annotations

import json
import logging
from datetime import datetime
from typing import Any
from uuid import UUID

import asyncpg

from voca.settings import get_settings

logger = logging.getLogger("voca.store")

_pool: asyncpg.Pool | None = None

_TABLES: dict[str, str] = {
    "profiles": "public.profiles",
    "sessions": "public.sessions",
    "transcripts": "public.transcripts",
    "cards": "public.cards",
    "card_reviews": "public.card_reviews",
    "user_languages": "public.user_languages",
}

# table.column -> the postgres type for payload values that arrive as ISO
# strings (asyncpg is strict; the old PostgREST path encoded everything as
# text). `fsrs_data` (jsonb) takes dict payloads; the jsonb codec below
# encodes them. Unlisted columns pass through as-is (text/uuid/enum/bool/int).
_COLUMN_TYPES: dict[str, dict[str, str]] = {
    "profiles": {
        "onboarded_at": "timestamptz",
        "updated_at": "timestamptz",
    },
    "sessions": {
        "start_time": "timestamptz",
        "end_time": "timestamptz",
        "created_at": "timestamptz",
    },
    "transcripts": {"created_at": "timestamptz"},
    "cards": {
        "last_review": "timestamptz",
        "next_review": "timestamptz",
        "created_at": "timestamptz",
    },
    "card_reviews": {"reviewed_at": "timestamptz"},
    "user_languages": {
        "last_practiced_at": "timestamptz",
        "onboarded_at": "timestamptz",
        "created_at": "timestamptz",
    },
}

# Only filters main.py issues; anything else is an app bug caught loudly.
_FILTERABLE: dict[str, set[str]] = {
    "profiles": {"id"},
    "sessions": {"id", "user_id", "kind", "status", "language"},
    "transcripts": {"session_id"},
    "cards": {"id", "user_id", "language"},
    "card_reviews": {"card_id", "session_id"},
    "user_languages": {"user_id", "language"},
}

# The composite key ON CONFLICT targets for upserts (matching the migrations).
_UPSERT_KEYS: dict[str, tuple[str, ...]] = {"user_languages": ("user_id", "language")}


class SingleRowError(Exception):
    """`.single()` found zero rows (PostgREST's "exactly one" contract)."""


class StoreResult:
    """What `.execute()` returns — PostgREST-shaped: `.data`, optional `.count`."""

    __slots__ = ("data", "count")

    def __init__(
        self, data: list[dict[str, Any]] | dict[str, Any] | None, count: int | None = None
    ):
        self.data = data
        self.count = count


async def _new_pool(dsn: str, statement_cache_size: int) -> asyncpg.Pool:
    async def _ready(conn: asyncpg.Connection) -> None:
        # JSONB columns round-trip as Python objects through the codec; every
        # pooled connection gets it (asyncpg codecs are per-connection).
        await conn.set_type_codec(
            "jsonb", encoder=json.dumps, decoder=json.loads, schema="pg_catalog", format="text"
        )

    return await asyncpg.create_pool(
        dsn,
        min_size=1,
        max_size=10,
        statement_cache_size=statement_cache_size,
        command_timeout=30,
        init=_ready,
    )


async def init_pool() -> None:
    """Open the process-wide pool (FastAPI lifespan startup)."""
    global _pool
    if _pool is not None:
        return
    settings = get_settings()
    try:
        _pool = await _new_pool(
            settings.database_url_unpooled or settings.database_url, statement_cache_size=1024
        )
    except Exception:
        if settings.database_url_unpooled and settings.database_url:
            logger.warning("direct database unreachable; falling back to the pooled URL")
            _pool = await _new_pool(settings.database_url, statement_cache_size=0)
        else:
            raise
    logger.info("database pool ready")


async def close_pool() -> None:
    """Close the pool (FastAPI lifespan shutdown)."""
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None


def _coerce(table_name: str, column: str, value: Any) -> Any:
    """Encode one payload/filter value the way asyncpg expects that column."""
    if not isinstance(value, str):
        return value
    if _COLUMN_TYPES.get(table_name, {}).get(column) == "timestamptz":
        return datetime.fromisoformat(value)
    return value


def _clean_row(row: asyncpg.Record) -> dict[str, Any]:
    """Record → plain dict with PostgREST-style wire values.

    Timestamps become ISO strings and UUIDs become strings — the shape the
    old PostgREST client put on the wire (transcript `since` filters compare
    against ISO text; response models declare string ids).
    """
    out: dict[str, Any] = {}
    for key in row.keys():
        value = row[key]
        if isinstance(value, datetime):
            out[key] = value.isoformat()
        elif isinstance(value, UUID):
            out[key] = str(value)
        else:
            out[key] = value
    return out


def _iso(value: str) -> datetime:
    return datetime.fromisoformat(value)


def table(name: str) -> TableQuery:
    """Start a query: `store.table("sessions").select("*").eq("user_id", u).execute()`."""
    if name not in _TABLES:
        raise ValueError(f"unknown table {name!r}")
    return TableQuery(name)


class TableQuery:
    """Fluent single-table query; `.execute()` runs it against the pool."""

    def __init__(self, table_name: str) -> None:
        self.table_name = table_name
        self.op = "select"
        self.columns = "*"
        self.payload: dict[str, Any] | list[dict[str, Any]] | None = None
        self._eq: dict[str, Any] = {}
        self._due_before: datetime | None = None
        self.order_col: str | None = None
        self.order_desc = False
        self.limit_n: int | None = None
        self.rng: tuple[int, int] | None = None
        self.wants_count = False
        self.single_mode: str | None = None  # None | "single" | "maybe"
        self._params: list[Any] = []

    def _add(self, value: Any) -> str:
        self._params.append(value)
        return f"${len(self._params)}"

    # --- builder methods (all return self, mirroring the old client) ---
    def select(self, columns: str = "*", **kwargs: Any) -> TableQuery:
        self.op = "select"
        self.columns = columns
        self.wants_count = kwargs.get("count") is not None
        return self

    def insert(self, values: dict[str, Any] | list[dict[str, Any]], **_kwargs: Any) -> TableQuery:
        self.op = "insert"
        self.payload = values
        return self

    def upsert(self, values: dict[str, Any], **_kwargs: Any) -> TableQuery:
        self.op = "upsert"
        self.payload = values
        return self

    def update(self, values: dict[str, Any], **_kwargs: Any) -> TableQuery:
        self.op = "update"
        self.payload = values
        return self

    def eq(self, column: str, value: Any) -> TableQuery:
        if column not in _FILTERABLE[self.table_name]:
            raise ValueError(f"unsupported filter {self.table_name}.{column}")
        self._eq[column] = value
        return self

    def or_(self, expression: str) -> TableQuery:
        """The due-cards filter: `next_review.lte.<iso>,next_review.is.null`.

        PostgREST token grammar: `column.op.value` — so `is.null` is op "is"
        with value "null" (the timestamp's fractional-seconds dots are safe:
        maxsplit keeps them in the value).
        """
        for token in expression.split(","):
            column, op, value = token.split(".", 2)
            if column != "next_review":
                raise ValueError(f"unsupported or_ token {token!r}")
            if op == "lte":
                self._due_before = _iso(value)
            elif op == "is" and value == "null":
                continue
            else:
                raise ValueError(f"unsupported or_ token {token!r}")
        return self

    def order(self, column: str, *, desc: bool = False) -> TableQuery:
        self.order_col = column
        self.order_desc = desc
        return self

    def limit(self, n: int) -> TableQuery:
        self.limit_n = n
        return self

    def range(self, first: int, last: int) -> TableQuery:
        self.rng = (first, last)
        return self

    def single(self) -> TableQuery:
        self.single_mode = "single"
        return self

    def maybe_single(self) -> TableQuery:
        self.single_mode = "maybe"
        return self

    # --- SQL assembly ---
    def _where_sql(self) -> str:
        clauses: list[str] = []
        if self._due_before is not None:
            clauses.append(f"(next_review <= {self._add(self._due_before)} OR next_review IS NULL)")
        for column, value in self._eq.items():
            clauses.append(f"{column} = {self._add(_coerce(self.table_name, column, value))}")
        return f" WHERE {' AND '.join(clauses)}" if clauses else ""

    def _order_sql(self) -> str:
        if not self.order_col:
            return ""
        direction = "DESC" if self.order_desc else "ASC"
        return f" ORDER BY {self.order_col} {direction}"

    def _paging_sql(self) -> str:
        parts = ""
        limit_n = self.limit_n
        offset = None
        if self.rng is not None:
            first, last = self.rng
            limit_n = last - first + 1
            offset = first
        if limit_n is not None:
            parts += f" LIMIT {self._add(limit_n)}"
        if offset:
            parts += f" OFFSET {self._add(offset)}"
        elif self.rng is not None:
            parts += f" OFFSET {self._add(self.rng[0])}"
        return parts

    def _values_sql(self, rows: list[dict[str, Any]], names: list[str]) -> str:
        groups = []
        for row in rows:
            placeholders = ", ".join(
                self._add(_coerce(self.table_name, name, row.get(name))) for name in names
            )
            groups.append(f"({placeholders})")
        return ", ".join(groups)

    def _sql(self) -> str:
        q = _TABLES[self.table_name]
        if self.op == "select":
            cols = (
                f"{self.columns}, count(*) OVER () AS __total" if self.wants_count else self.columns
            )
            return (
                f"SELECT {cols} FROM {q}{self._where_sql()}{self._order_sql()}{self._paging_sql()}"
            )
        if self.op == "insert":
            rows = self.payload if isinstance(self.payload, list) else [self.payload]
            names = sorted({key for row in rows for key in row})
            return (
                f"INSERT INTO {q} ({', '.join(names)}) "
                f"VALUES {self._values_sql(rows, names)} RETURNING *"
            )
        if self.op == "upsert":
            names = sorted(self.payload or {})
            keys = _UPSERT_KEYS.get(self.table_name)
            if not keys:
                raise ValueError(f"no upsert key defined for {self.table_name!r}")
            updates = ", ".join(
                f"{name} = {self._add(_coerce(self.table_name, name, (self.payload or {})[name]))}"
                for name in names
                if name not in keys
            )
            return (
                f"INSERT INTO {q} ({', '.join(names)}) VALUES {self._values_sql([self.payload or {}], names)} "
                f"ON CONFLICT ({', '.join(sorted(keys))}) DO UPDATE SET {updates} RETURNING *"
            )
        if self.op == "update":
            updates = self.payload or {}
            sets = ", ".join(
                f"{name} = {self._add(_coerce(self.table_name, name, updates[name]))}"
                for name in sorted(updates)
            )
            return f"UPDATE {q} SET {sets}{self._where_sql()} RETURNING *"
        raise ValueError(f"unsupported op {self.op!r}")

    # --- execution ---
    async def execute(self) -> StoreResult:
        sql = self._sql()
        used = self._params
        self._params = []
        pool = _require_pool()
        async with pool.acquire() as conn:
            rows = await conn.fetch(sql, *used)
        if self.wants_count:
            count = int(rows[0]["__total"]) if rows else 0
            data = [dict({k: v for k, v in _clean_row(r).items() if k != "__total"}) for r in rows]
        else:
            count = None
            data = [_clean_row(r) for r in rows]
        if self.single_mode == "single" and not data:
            raise SingleRowError(f"{self.table_name}: no row matched")
        if self.single_mode in ("single", "maybe"):
            return StoreResult(data[0] if data else None, count)
        return StoreResult(data, count)


def _require_pool() -> asyncpg.Pool:
    if _pool is None:
        raise RuntimeError("database pool not initialized — call init_pool() at startup")
    return _pool


def pool() -> asyncpg.Pool:
    """The pool, for consumers that take a asyncpg.Pool (the memory store)."""
    return _require_pool()


async def ensure_profile(user_id: str) -> None:
    """Idempotent profile-creation hook: run at JWT-verification time.

    Replaces the Supabase-era `on_auth_user_created` trigger (Neon's Managed
    Auth owns `neon_auth.user`, so no trigger can attach to it): every
    authenticated request guarantees the FK anchor row exists before
    anything user-scoped is written. ON CONFLICT keeps it a cheap no-op for
    established users. The owner-role connection bypasses RLS, matching the
    old trigger's SECURITY DEFINER semantics.
    """
    async with pool().acquire() as conn:
        await conn.execute(
            "INSERT INTO public.profiles (id) VALUES ($1) ON CONFLICT (id) DO NOTHING",
            user_id,
        )
