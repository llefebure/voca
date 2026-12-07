"""Agent memory: store resolution, per-learner namespaces, migration drift guard.

Fully offline: the configured Postgres store is swapped for an `InMemoryMemoryStore`
(monkeypatched module global), real agent runs use `TestModel`/`FunctionModel`, and
the migration contract is asserted by parsing the SQL file (`test_language_domain`
style). No test ever touches a real Postgres.
"""

import asyncio
import json
from contextlib import contextmanager
from pathlib import Path

import pytest
from pydantic_ai import capture_run_messages
from pydantic_ai.messages import ModelRequest, ModelResponse, TextPart, ToolCallPart, ToolReturnPart
from pydantic_ai.models.function import FunctionModel
from pydantic_ai.models.test import TestModel
from pydantic_ai.tools import ToolDefinition
from pydantic_ai_harness.memory import InMemoryMemoryStore, PostgresMemoryStore

from voca.agents.post_session_agent import post_session_agent
from voca.agents.tutor_agent import tutor_agent
from voca.services import memory as memory_service
from voca.services.languages import DEFAULT_LANGUAGE
from voca.settings import get_settings

ANALYST_RESULT = {
    "new_cards": [],
    "reviewed_cards": [],
    "recap": {"positives": [], "key_corrections": [], "next_time_preview": "next time"},
}


@pytest.fixture(autouse=True)
def _reset_memory_globals():
    """Keep the module's pool/store globals from leaking between tests."""
    saved_pool, saved_store = memory_service._pool, memory_service._store
    memory_service._pool, memory_service._store = None, None
    yield
    memory_service._pool, memory_service._store = saved_pool, saved_store


@contextmanager
def configured_store(store):
    saved = memory_service._store
    memory_service._store = store
    try:
        yield
    finally:
        memory_service._store = saved


def tutor_deps(**overrides) -> dict:
    """A full TutorDeps fixture (shape mirrors tests/test_agents.py)."""
    base: dict = {
        "user_id": "user-1",
        "session_id": "session-1",
        "user_profile": {"target_language": "es"},
        "due_cards": [],
        "events": asyncio.Queue(),
        "record_event": None,
    }
    base.update(overrides)
    return base


def analyst_deps(**overrides) -> dict:
    base: dict = {
        "user_id": "u1",
        "session_id": "s1",
        "transcript": [{"speaker": "user", "text": "¿Qué pones?"}],
        "due_cards": [],
        "existing_cards": [],
        "target_language": "es",
    }
    base.update(overrides)
    return base


class _Ctx:
    """Just enough of pydantic-ai's RunContext for the namespace resolvers."""

    def __init__(self, deps: dict) -> None:
        self.deps = deps


# --- Store resolution ------------------------------------------------------------------


async def test_resolve_memory_store_returns_the_configured_store():
    store = InMemoryMemoryStore()
    with configured_store(store):
        assert memory_service.resolve_memory_store(None) is store


async def test_resolve_memory_store_falls_back_to_a_fresh_in_process_store():
    first = memory_service.resolve_memory_store(None)
    second = memory_service.resolve_memory_store(None)
    assert isinstance(first, InMemoryMemoryStore)
    # Fresh per run: no cross-run, cross-user leftovers in the degraded mode.
    assert first is not second


async def test_startup_without_db_url_warns_and_degrades_to_per_process(caplog):
    import os

    with pytest.MonkeyPatch.context() as patcher:
        patcher.delenv(memory_service.SUPABASE_DB_URL_ENV, raising=False)
        os.environ.pop(memory_service.SUPABASE_DB_URL_ENV, None)
        # The settings module caches a construction: a worktree's real
        # src/voca/.env may have carried SUPABASE_DB_URL into it at import —
        # drop the cache so the pop above actually degrades the store.
        get_settings.cache_clear()
        await memory_service.startup_tutor_memory()
    get_settings.cache_clear()
    assert memory_service._store is None
    assert memory_service._pool is None
    assert memory_service.SUPABASE_DB_URL_ENV in caplog.text


async def test_configured_postgres_store_is_the_resolved_one():
    """The resolver surfaces whatever the lifespan configured (type only; no I/O)."""
    configured = PostgresMemoryStore(pool=object(), table=memory_service.MEMORY_TABLE)
    with configured_store(configured):
        assert memory_service.resolve_memory_store(None) is configured


# --- Namespace -----------------------------------------------------------------------


class TestMemoryNamespace:
    def test_user_and_language_scope(self):
        assert memory_service.memory_namespace("user-1", "es") == "user-1/es"

    def test_missing_language_falls_back_to_the_default(self):
        assert memory_service.memory_namespace("user-1", None) == f"user-1/{DEFAULT_LANGUAGE}"

    def test_missing_user_id_raises_never_crosses_tenants(self):
        with pytest.raises(ValueError):
            memory_service.memory_namespace("", "es")

    def test_tutor_resolver_reads_the_session_language(self):
        ctx = _Ctx({"user_id": "user-1", "user_profile": {"target_language": "es"}})
        assert memory_service.tutor_memory_namespace(ctx) == "user-1/es"

    def test_tutor_resolver_defaults_when_profile_is_empty(self):
        ctx = _Ctx({"user_id": "user-1", "user_profile": {}})
        assert memory_service.tutor_memory_namespace(ctx) == f"user-1/{DEFAULT_LANGUAGE}"

    def test_analyst_resolver_reads_target_language(self):
        ctx = _Ctx({"user_id": "u1", "target_language": "es"})
        assert memory_service.analyst_memory_namespace(ctx) == "u1/es"

    def test_analyst_resolver_defaults_when_unset(self):
        ctx = _Ctx({"user_id": "u1"})
        assert memory_service.analyst_memory_namespace(ctx) == f"u1/{DEFAULT_LANGUAGE}"


# --- The tutor's read-only tool filter -------------------------------------------------


class TestHideWriteTools:
    def _defs(self, *names: str) -> list[ToolDefinition]:
        return [ToolDefinition(name=name) for name in names]

    async def test_drops_exactly_write_and_delete(self):
        kept = await memory_service.HIDE_WRITE_TOOLS.prepare_tools(
            None,
            self._defs("write_memory", "read_memory", "delete_memory", "search_memory"),
        )
        assert [td.name for td in kept] == ["read_memory", "search_memory"]

    async def test_passes_panel_tools_through_untouched(self):
        kept = await memory_service.HIDE_WRITE_TOOLS.prepare_tools(
            None,
            self._defs("show_panel", "write_memory", "hide_panel", "search_memory"),
        )
        assert [td.name for td in kept] == ["show_panel", "hide_panel", "search_memory"]


# --- Migration drift guard -------------------------------------------------------------


def memory_migrations() -> list[Path]:
    paths = sorted(
        (Path(__file__).resolve().parents[1] / "supabase" / "migrations").glob(
            "*add_agent_memory.sql"
        )
    )
    assert paths, "add_agent_memory migration missing"
    return paths


class TestMigrationPrecreatesTheMemorySchema:
    """The store's runtime self-heal must be a no-op: the migration is the baseline."""

    def test_exactly_one_migration(self):
        assert len(memory_migrations()) == 1

    def test_store_table_name_matches_the_migration(self):
        sql = memory_migrations()[0].read_text()
        assert memory_service.MEMORY_TABLE == "agent_memory"
        assert f"CREATE TABLE public.{memory_service.MEMORY_TABLE} (" in sql

    def test_agent_memory_columns_include_the_write_metadata_column(self):
        sql = memory_migrations()[0].read_text()
        table_block = sql.split("CREATE TABLE public.agent_memory (")[1].split(");")[0]
        for column in (
            "path TEXT PRIMARY KEY",
            "content TEXT NOT NULL",
            "version BIGINT NOT NULL DEFAULT 1",
            "last_operation_id TEXT",
            "write_metadata JSONB",
        ):
            assert column in table_block, f"migration lacks `{column}` in agent_memory"

    def test_operations_sequence_and_metadata_tables(self):
        sql = memory_migrations()[0].read_text()
        assert "CREATE TABLE public.agent_memory_operations (" in sql
        ops_block = sql.split("CREATE TABLE public.agent_memory_operations (")[1].split(");")[0]
        for column in (
            "fingerprint TEXT NOT NULL",
            "existed BOOLEAN NOT NULL",
            "completed BOOLEAN NOT NULL",
        ):
            assert column in ops_block
        assert "CREATE SEQUENCE public.agent_memory_versions MINVALUE 0 START 0" in sql
        assert "CREATE TABLE public.agent_memory_metadata (" in sql
        assert "VALUES (TRUE, TRUE)" in sql  # the versions_initialized seed row

    def test_path_index_uses_the_binary_collation(self):
        sql = memory_migrations()[0].read_text()
        assert 'CREATE INDEX agent_memory_path_idx ON public.agent_memory (path COLLATE "C")' in sql

    def test_all_three_tables_enable_rls(self):
        sql = memory_migrations()[0].read_text()
        for table in ("agent_memory", "agent_memory_operations", "agent_memory_metadata"):
            assert f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY" in sql
        assert sql.count("ENABLE ROW LEVEL SECURITY") == 3


# --- Behavioral round-trips (the real capability config, scripted model) ----------------


def _final_text_after_tool_return(messages) -> ModelResponse:
    returns = [
        part
        for message in messages
        if isinstance(message, ModelRequest)
        for part in message.parts
        if isinstance(part, ToolReturnPart)
    ]
    return ModelResponse(parts=[TextPart(str(returns[-1].content) if returns else "")])


async def test_tutor_read_memory_resolves_to_the_learner_notebook():
    """read_memory goes to `{user_id}/{language}/main/…` in the configured store."""
    store = InMemoryMemoryStore()
    await store.write(
        "user-1/es/main/MEMORY.md", "Interests: architecture and tapas", expected_version=None
    )

    def script(messages, _info):
        if any(isinstance(p, ToolReturnPart) for m in messages for p in m.parts):
            return _final_text_after_tool_return(messages)
        return ModelResponse(
            parts=[ToolCallPart("read_memory", {"file": "MEMORY.md"}, tool_call_id="t1")]
        )

    with configured_store(store):
        with tutor_agent.override(model=FunctionModel(script)):
            await tutor_agent.run("Hola", deps=tutor_deps())
    file = await store.read("user-1/es/main/MEMORY.md", max_chars=1000)
    assert file is not None and "architecture and tapas" in file.content


async def test_tutor_receives_the_notebook_injection_each_turn():
    store = InMemoryMemoryStore()
    await store.write(
        "user-1/es/main/MEMORY.md",
        "Interests: architecture and tapas\nLevel: A2",
        expected_version=None,
    )
    with configured_store(store):
        with tutor_agent.override(model=TestModel(call_tools=[])):
            with capture_run_messages() as messages:
                await tutor_agent.run("Hola", deps=tutor_deps())
    # The snapshot is a user-role part before the prompt; its body quotes the
    # notebook (data-class reprs elide content, so compare against `.content`).
    contents = "\n".join(
        str(part.content)
        for message in messages
        if isinstance(message, ModelRequest)
        for part in message.parts
        if hasattr(part, "content")
    )
    assert "Interests: architecture and tapas" in contents
    assert "### MEMORY.md" in contents


async def test_analyst_write_memory_lands_in_the_learner_notebook():
    """The analyst is the writer: its write_memory call reaches the shared scope."""
    store = InMemoryMemoryStore()

    def script(messages, _info):
        if any(isinstance(p, ToolReturnPart) for m in messages for p in m.parts):
            return ModelResponse(parts=[TextPart(json.dumps(ANALYST_RESULT))])
        return ModelResponse(
            parts=[
                ToolCallPart(
                    "write_memory",
                    {"content": "Loves tapas nights and Gaudí architecture", "file": "MEMORY.md"},
                    tool_call_id="t1",
                )
            ]
        )

    with configured_store(store):
        with post_session_agent.override(model=FunctionModel(script)):
            await post_session_agent.run("Analyze the session.", deps=analyst_deps())
    file = await store.read("u1/es/main/MEMORY.md", max_chars=1000)
    assert file is not None
    assert file.content.startswith("Loves tapas nights and Gaudí architecture")


async def test_analyst_writes_stay_out_of_another_learners_namespace():
    store = InMemoryMemoryStore()
    # Another learner's language notebook: must stay untouched.
    await store.write("other-user/fr/main/MEMORY.md", "existing", expected_version=None)

    def script(messages, _info):
        if any(isinstance(p, ToolReturnPart) for m in messages for p in m.parts):
            return ModelResponse(parts=[TextPart(json.dumps(ANALYST_RESULT))])
        return ModelResponse(
            parts=[
                ToolCallPart(
                    "write_memory",
                    {"content": "Loves tapas", "file": "MEMORY.md"},
                    tool_call_id="t1",
                )
            ]
        )

    with configured_store(store):
        with post_session_agent.override(model=FunctionModel(script)):
            await post_session_agent.run("Analyze the session.", deps=analyst_deps())
    other = await store.read("other-user/fr/main/MEMORY.md", max_chars=1000)
    assert other.content == "existing"
    written = await store.read("u1/es/main/MEMORY.md", max_chars=1000)
    assert written.content.startswith("Loves tapas")
