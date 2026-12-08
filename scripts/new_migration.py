"""Create a new Neon migration file with the project's naming convention.

Voca migration filenames are hand-off-limits: this script (via
`uv run task migration:new -- <name>`) is the only documented way to create
one, so sequence numbers are never mistyped.

Since the Neon cutover, filenames are `NNNN_<name>.sql` under `db/migrations/`
— a 4-digit zero-padded sequence, then the snake_case name. `scripts/
db_migrate.py` keys migrations by the `NNNN` prefix and refuses anything
else, so a hand-typed or mis-numbered file can never silently skip
application. The `<name>` is sanitized to snake_case, an existing target file
is refused (never overwrite), and the file is created EMPTY — fill in the SQL
after. The next number is always the highest existing one plus one, so a
migration stamped by another agent can't collide. Stdlib-only, offline.

Usage (single argument — through `task migration:new --` the name is best
typed snake_case; this direct call accepts quoted multi-word names too):

    uv run task migration:new -- add_card_reviews
    uv run python scripts/new_migration.py "Add Card Reviews"
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS_DIR = REPO_ROOT / "db" / "migrations"


def sanitize_name(name: str) -> str:
    """Lowercase and snake-case a migration name (e.g. "Add Card Reviews")."""
    cleaned = re.sub(r"[^a-z0-9]+", "_", name.lower())
    cleaned = cleaned.strip("_")
    if not cleaned:
        raise ValueError("migration name is empty after sanitization")
    return cleaned


def next_version(migrations_dir: Path) -> int:
    """The next 4-digit sequence: highest existing prefix + 1."""
    numbers = []
    for path in migrations_dir.glob("*.sql"):
        match = re.match(r"^(\d{4})_", path.name)
        if match:
            numbers.append(int(match.group(1)))
    return (max(numbers) + 1) if numbers else 1


def create_migration(name: str, migrations_dir: Path) -> Path:
    """Create the empty migration file and return its path.

    The 4-digit sequence is allocated as max-existing + 1 at creation time, so
    two migrations stamped after the same generation still order correctly —
    but two parallel creators can race on the same number (both see the same
    max); an existing target is then refused (never overwrite).
    """
    migrations_dir.mkdir(parents=True, exist_ok=True)
    target = migrations_dir / f"{next_version(migrations_dir):04d}_{sanitize_name(name)}.sql"
    if target.exists():
        raise FileExistsError(f"migration already exists: {target.name}")
    target.touch()
    return target


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("name", help="migration name; sanitized to snake_case")
    args = parser.parse_args(argv)
    try:
        target = create_migration(args.name, MIGRATIONS_DIR)
    except (ValueError, FileExistsError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    print(f"created {target.relative_to(REPO_ROOT)} (empty — fill in the SQL)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
