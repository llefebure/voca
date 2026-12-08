"""Shared test fixtures.

Tests must run offline and deterministically: the `voca.db` engine is replaced
with a small fluent fake (patched at the `voca.db.engine` seam, which every
per-table db module resolves at call time), JWT verification is stubbed, and
LLM-backed agent runs are avoided (TestModel overrides or stubbed `run`
functions).
"""

import os
from dataclasses import dataclass, field
from typing import Any
from uuid import uuid4

import pytest

# Must be set before `voca.settings` is imported anywhere.
os.environ.setdefault("DATABASE_URL", "postgresql://dummy:dummy@localhost:5432/dummy")
os.environ.setdefault("DATABASE_URL_UNPOOLED", "postgresql://dummy:dummy@localhost:5432/dummy")
os.environ.setdefault("NEON_AUTH_JWKS_URL", "https://dummy.neon.example/jwks.json")
os.environ.setdefault("NEON_AUTH_BASE_URL", "https://dummy.neon.example")


@dataclass
class FakeResult:
    data: Any = None
    error: Any = None
    count: Any = None


@dataclass
class FakeStoreQuery:
    """Fluent builder mirroring the Neon query calls `voca.db` makes."""

    client: FakeStore
    table: str
    operation: str = "select"
    filters: dict[str, Any] = field(default_factory=dict)
    payload: Any = None

    # --- builder methods (all return self, like the real client) ---
    def select(self, *_args: Any, **kwargs: Any) -> FakeStoreQuery:
        self.operation = "select"
        self.wants_count = kwargs.get("count") is not None
        return self

    def insert(self, values: Any, **_kwargs: Any) -> FakeStoreQuery:
        self.operation = "insert"
        self.payload = values
        rows = values if isinstance(values, list) else [values]
        self.client.inserted.setdefault(self.table, []).extend(rows)
        return self

    def upsert(self, values: Any, **_kwargs: Any) -> FakeStoreQuery:
        self.operation = "upsert"
        self.payload = values
        rows = values if isinstance(values, list) else [values]
        self.client.upserted.setdefault(self.table, []).extend(rows)
        return self

    def update(self, values: Any, **_kwargs: Any) -> FakeStoreQuery:
        self.operation = "update"
        self.payload = values
        return self

    def eq(self, column: str, value: Any) -> FakeStoreQuery:
        self.filters[column] = value
        return self

    def lt(self, _column: str, _value: Any) -> FakeStoreQuery:
        return self

    def or_(self, _expression: str) -> FakeStoreQuery:
        return self

    def order(self, *_args: Any, **_kwargs: Any) -> FakeStoreQuery:
        return self

    def limit(self, *_args: Any, **_kwargs: Any) -> FakeStoreQuery:
        return self

    def range(self, first: int, last: int) -> FakeStoreQuery:
        self._range = (first, last)
        return self

    def single(self) -> FakeStoreQuery:
        self._single = True
        return self

    def maybe_single(self) -> FakeStoreQuery:
        self._single = True
        return self

    # --- terminal call ---
    async def execute(self) -> FakeResult:
        key = (self.table, self.operation)
        if key in self.client.results:
            data = self.client.results[key]
        elif self.operation == "insert":
            rows = self.payload if isinstance(self.payload, list) else [self.payload]
            # Simulate the database fill-ins PostgREST returns for inserted rows.
            data = [{**row, "id": row.get("id", str(uuid4()))} for row in rows]
        else:
            data = []
        # `.single()`/`.maybe_single()` return the row itself, not a list.
        if getattr(self, "_single", False) and isinstance(data, list):
            data = data[0] if data else None
        # `.range(first, last)` slices the full result like PostgREST does.
        full_data = data
        rng = getattr(self, "_range", None)
        if rng and isinstance(data, list):
            data = data[rng[0] : rng[1] + 1]
        # Record select filters after builder completion, so assertions can check
        # query scoping (e.g. the language filter on cards/sessions selects).
        if self.operation == "select":
            self.client.select_filters.setdefault(self.table, []).append(dict(self.filters))
            if rng:
                self.client.select_ranges.setdefault(self.table, []).append(rng)
        # Record update rows after builder completion, so filters applied after
        # `.update(...)` (e.g. `.eq("id", …)`) are captured.
        if self.operation == "update":
            self.client.updated.setdefault(self.table, []).append(
                {"values": self.payload, "filters": dict(self.filters)}
            )
        return FakeResult(
            data=data,
            count=len(full_data) if getattr(self, "wants_count", False) else None,
        )


@dataclass
class FakeStore:
    """Fake `voca.services.store`: the same `.table(...)` fluent builder + auth stub."""

    results: dict[tuple[str, str], Any] = field(default_factory=dict)
    inserted: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    upserted: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    updated: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    select_filters: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    select_ranges: dict[str, list[tuple[int, int]]] = field(default_factory=dict)

    def table(self, name: str) -> FakeStoreQuery:
        return FakeStoreQuery(client=self, table=name)

    def inserted_rows(self, table: str) -> list[dict[str, Any]]:
        return self.inserted.get(table, [])

    def upserted_rows(self, table: str) -> list[dict[str, Any]]:
        return self.upserted.get(table, [])

    def updated_rows(self, table: str) -> list[dict[str, Any]]:
        return self.updated.get(table, [])

    def select_filters_rows(self, table: str) -> list[dict[str, Any]]:
        return self.select_filters.get(table, [])

    def select_ranges_rows(self, table: str) -> list[tuple[int, int]]:
        return self.select_ranges.get(table, [])


@pytest.fixture
def fake_store(monkeypatch):
    """Replace the data engine used inside `voca.db` with the fake."""
    from voca.db import engine as db_engine

    client = FakeStore()
    # Every voca.db module resolves `engine.table(...)` at call time; the fake
    # is a drop-in for the fluent client (same `.table(...)` builder + auth-less).
    monkeypatch.setattr(db_engine, "table", client.table)
    return client


VALID_TOKEN = "valid-token"
TEST_USER = "user-1"


@pytest.fixture(autouse=True)
def fake_auth(monkeypatch):
    """Stub JWT verification: `Bearer valid-token` -> the fake user; else 401 material.

    Every endpoint test sends `Bearer valid-token`; token-rejection tests rely
    on the wrong-token branch (`InvalidTokenError`) and the resilience tests
    override `voca.main.verify_token` themselves.
    """
    from jwt import InvalidTokenError

    from voca import main as voca_main
    from voca.db import engine as db_engine

    def fake_verify(token: str) -> dict[str, Any]:
        if token != VALID_TOKEN:
            raise InvalidTokenError("invalid token")
        return {"sub": TEST_USER, "email": "user-1@voca.local"}

    monkeypatch.setattr(voca_main, "verify_token", fake_verify)

    async def fake_ensure_profile(_user_id: str) -> None:
        pass

    monkeypatch.setattr(db_engine, "ensure_profile", fake_ensure_profile)
