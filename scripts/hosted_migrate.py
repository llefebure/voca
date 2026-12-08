"""Apply migrations to one named Neon branch (e.g. production) in one shot.

Env:sync keeps a checkout's env files on ITS branch, so targeting a different
branch needs a temp env file: pin the branch, `neon env pull --file` into a
gitignored scratch file, run scripts/db_migrate.py against its unpacked DSN,
then re-pin the previous branch. Secrets live only in the temp file
(`supabase/.temp`-style scratch lives in `.db-scratch/`, gitignored pattern
below writes it once). Never prints values.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import json

from scripts.worktree_env import read_kv

SCRATCH = Path(".env.neon-scratch")

def _say(msg: str) -> None:
    print(msg, file=sys.stderr)


def _run(args: list[str]) -> str:
    proc = subprocess.run(["neon", *args], capture_output=True, text=True, timeout=600)
    if proc.returncode != 0:
        _say((proc.stdout + proc.stderr).strip())
        raise SystemExit(f"neon CLI failed: {' '.join(args)}")
    return proc.stdout + proc.stderr


def main() -> int:
    argv = sys.argv[1:]
    if len(argv) != 1 or not argv[0] or argv[0].startswith("-"):
        _say("usage: hosted_migrate.py <branch-name>")
        return 2
    branch = argv[0]
    previous = json.loads(Path(".neon").read_text()).get("branch") if Path(".neon").exists() else None
    _say(f"==> pinning {branch!r} (previous pin: {previous!r})")
    _run(["checkout", branch, "--no-env-pull"])
    _run(["env", "pull", "--file", str(SCRATCH)])
    env = read_kv(SCRATCH)
    try:
        import os

        os.environ["DATABASE_URL_UNPOOLED"] = env["DATABASE_URL_UNPOOLED"]
        os.environ["DATABASE_URL"] = env["DATABASE_URL"]
        proc = subprocess.run(
            ["uv", "run", "python", "scripts/db_migrate.py"], check=False, timeout=1200
        )
    finally:
        if previous and previous != branch:
            _say(f"==> restoring the previous pin: {previous!r}")
            _run(["checkout", previous, "--no-env-pull"])
            SCRATCH.unlink(missing_ok=True)
        else:
            _say("==> run `uv run task env:sync` to refresh local env files")
    return proc.returncode


if __name__ == "__main__":
    sys.exit(main())
