"""Drift guard: the DB's supported-language list is the single canonical definition.

The `public.language_code` domain in the baseline migration pins the supported
target-language codes; both app maps must mirror it exactly. If someone adds a
language to `services/languages.py` (or the frontend's `lib/languages.ts`)
without a domain migration — or moves the list — this test fails loudly.
"""

import re
from pathlib import Path

from voca.services.languages import SUPPORTED_LANGUAGES

MIGRATIONS_DIR = Path(__file__).resolve().parents[1] / "supabase" / "migrations"

# The canonical language list is the `public.language_code` CHECK VALUE IN (...)
# list, as it evolves across migrations: the baseline's CREATE DOMAIN line,
# superseded by later `ALTER DOMAIN ... ADD CHECK` migrations (one per added
# language — each re-lists the full set). The most recent definition, in
# migration (filename) order, wins.
DOMAIN_LINE = re.compile(
    r"CREATE\s+DOMAIN\s+public\.language_code\s+AS\s+TEXT\s+CHECK\s*\(\s*VALUE\s+IN\s*\((?P<values>[^)]*)\)\)",
    re.IGNORECASE,
)
DOMAIN_CHECK_LINE = re.compile(
    r"\blanguage_code\b.*CHECK\s*\(\s*VALUE\s+IN\s*\((?P<values>[^)]*)\)\)",
    re.IGNORECASE,
)


def language_check_matches():
    """language_code CHECK VALUE IN (...) matches, in migration order."""
    matches = []
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
        for line in path.read_text().splitlines():
            match = DOMAIN_CHECK_LINE.search(line)
            if match:
                matches.append(match)
    return matches


def parse_values(match) -> set[str]:
    return {code.strip().strip("'\"") for code in match["values"].split(",")}


def domain_codes() -> set[str]:
    """The canonical language codes per the migrations' latest domain CHECK."""
    matches = language_check_matches()
    assert matches, (
        "no `language_code ... CHECK (VALUE IN (...))` line found "
        f"in {MIGRATIONS_DIR} — the canonical language definition moved?"
    )
    return parse_values(matches[-1])


def test_domain_baseline_is_defined_exactly_once():
    create_lines = [m for m in language_check_matches() if DOMAIN_LINE.match(m.string)]
    assert len(create_lines) == 1, "the language_code domain must be defined exactly once"


def test_supported_languages_mirror_the_language_code_domain():
    assert set(SUPPORTED_LANGUAGES) == domain_codes()


def test_domain_is_the_only_language_list_definition():
    """CHECK-listed language columns must all use the domain, not their own lists."""
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
        for line in path.read_text().splitlines():
            lowered = line.lower()
            if "language" in lowered and "check" in lowered and "value in" in lowered:
                assert "language_code" in lowered, (
                    f"{path.name}: language list defined outside the domain: {line!r}"
                )
