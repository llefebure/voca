"""The `voca.db` engine seam: every db module resolves queries through it.

The engine delegates to `services.store` (the asyncpg Neon client); the
offline fake in conftest patches exactly this module's members (`table` +
`ensure_profile`), so the per-table modules — and these tests — pin the
delegation contract in one place. The behavior test lives next to the httpx
`client` fixture in tests/test_sessions.py.
"""

import pytest

from voca.db import engine as db_engine
from voca.services import store

TEST_USER = "user-1"


@pytest.mark.asyncio
async def test_table_delegates_to_the_services_store(monkeypatch):
    """`engine.table(name)` returns the store's builder for that table."""

    class _Stub:
        def __init__(self, name):
            self.name = name

    seen = []

    def fake_table(name):
        seen.append(name)
        return _Stub(name)

    monkeypatch.setattr(store, "table", fake_table)
    builder = db_engine.table("profiles")
    assert seen == ["profiles"]
    assert isinstance(builder, _Stub)
