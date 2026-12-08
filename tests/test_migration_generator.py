"""Offline tests for scripts/new_migration.py — the migration filename generator.

Filenames are generated, never hand-typed (see `uv run task migration:new`);
these tests pin the Neon-era sequence format (`NNNN_<name>.sql`), name
sanitization, numbering, and collision refusal against fixture directories.

The filename contract matters beyond formatting: `scripts/db_migrate.py` keys
migrations by the 4-digit `NNNN` prefix and refuses anything else, so a
hand-typed or mis-numbered file can never silently skip application. These
tests keep the generator on the canonical format permanently.
"""

import re
from pathlib import Path

from scripts.new_migration import create_migration, sanitize_name


def make_dir(tmp_path: Path, *files: str) -> Path:
    migrations = tmp_path / "migrations"
    migrations.mkdir(exist_ok=True)
    for name in files:
        (migrations / name).touch()
    return migrations


# --- filename contract -------------------------------------------------------------------


def test_created_filenames_are_canonical(tmp_path):
    """A 4-digit zero-padded sequence, then underscore, then a snake_case name."""
    migrations = make_dir(tmp_path)
    target = create_migration("add card reviews", migrations)
    assert re.fullmatch(r"0001_add_card_reviews\.sql", target.name)
    assert target.exists()
    assert target.stat().st_size == 0  # migration files start empty; fill in the SQL


def test_existing_migrations_never_shift_the_numbering(tmp_path):
    """The next file takes the highest existing NNNN + 1 (never reuses a number)."""
    migrations = make_dir(tmp_path, "0007_add_agent_memory.sql", "0003_initial.sql")
    target = create_migration("new thing", migrations)
    assert target.name == "0008_new_thing.sql"


def test_first_migration_is_0001(tmp_path):
    migrations = make_dir(tmp_path, "README.md")
    target = create_migration("initial schema", migrations)
    assert target.name == "0001_initial_schema.sql"


# --- collision refusal ---------------------------------------------------------------


def test_rapid_creations_advance_and_never_overwrite(tmp_path):
    """Two creators called back-to-back take the next free number (no overwrite)."""
    migrations = make_dir(tmp_path)
    first = create_migration("add cards", migrations)
    second = create_migration("add cards", migrations)
    assert first.name == "0001_add_cards.sql"
    assert second.name == "0002_add_cards.sql"


def test_create_migration_refuses_an_existing_target(tmp_path, monkeypatch):
    """A number a racing creator already claimed: the loser refuses, never
    overwrites (next_version pinned to force the collision deterministically)."""
    from scripts import new_migration as nm

    monkeypatch.setattr(nm, "next_version", lambda _d: 1)
    migrations = make_dir(tmp_path, "0001_add_cards.sql")
    try:
        nm.create_migration("add cards", migrations)
    except FileExistsError:
        return
    raise AssertionError("existing target was silently overwritten")


# --- name sanitization ----------------------------------------------------------------


def test_sanitize_name_snake_cases():
    assert sanitize_name("Add Card Reviews") == "add_card_reviews"
    assert sanitize_name("  Multi-Language & SRS!  ") == "multi_language_srs"
    assert sanitize_name("already_snake_case") == "already_snake_case"


def test_sanitize_name_rejects_an_empty_result():
    for bad in ("", "   ", "---", "///"):
        try:
            sanitize_name(bad)
        except ValueError:
            continue
        raise AssertionError(f"empty-ish name {bad!r} was accepted")
