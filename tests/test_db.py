"""The voca.db client seam: lazy construction, loud failure, test injection."""

import threading
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from voca.db import async_ as db_async
from voca.db import client as db_client
from voca.settings import get_settings


def test_get_client_is_cached():
    """One client per process: repeated get_client() calls return the same object."""
    assert db_client.get_client() is db_client.get_client()


def test_injected_client_is_returned(monkeypatch):
    """The `_client` module attribute is the test seam; get_client() returns it.

    conftest's fake_supabase fixture relies on exactly this — and on every
    voca.db module resolving the client through get_client() at call time.
    """
    fake = SimpleNamespace(auth="fake-auth")
    monkeypatch.setattr(db_client, "_client", fake)
    assert db_client.get_client() is fake


def test_missing_required_env_fails_loudly_on_first_use(monkeypatch):
    """No import-order tricks anywhere; the loud failure moved to first use.

    Importing voca.db.client (or voca.main) touches no env; but the first
    actual client need raises ValidationError for the missing pair — the
    old import-time ValueError, relocated.
    """
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_SERVICE_ROLE_KEY", raising=False)
    monkeypatch.setattr(db_client, "_client", None)
    get_settings.cache_clear()
    try:
        with pytest.raises(ValidationError):
            db_client.get_client()
    finally:
        get_settings.cache_clear()  # rebuilds fine once env is restored (teardown)


@pytest.mark.asyncio
async def test_run_db_executes_off_the_event_loop():
    """run_db runs the blocking .execute() in a worker thread, not on the loop."""

    class _Query:
        def __init__(self):
            self.threads = []

        def execute(self):  # the blocking call a real query builder would end with
            self.threads.append(threading.current_thread())
            return SimpleNamespace(data=[{"ok": True}])

    query = _Query()
    res = await db_async.run_db(query)

    assert res.data == [{"ok": True}]
    assert query.threads[0] is not threading.current_thread()  # executed off the loop
