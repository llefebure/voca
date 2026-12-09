"""Operate the shared Neon branches for Voca development.

Hosted-Neon era: local stacks per worktree are replaced by Neon database
branches on the linked project (`.neon`). This script wraps the `neon` CLI for
the two branch operations the repo needs:

- `reset` — rebuild the shared `dev` branch: ensure it exists (`neon checkout
  dev --create`, which applies the neon.ts policy — Auth + Data API + TTL —
  to the new branch), then re-syncs env files (`uv run task env:sync`),
  re-applies migrations (`uv run task db:migrate`) and re-seeds the test
  login (`uv run task ensure-dev-user`). Copy-on-write means the branch
  starts as a live clone of production; migrations and the seed make it
  self-consistent for development. Requires `neon login` and a linked
  project (`.neon`).
- `remove <name>` — delete a database branch. Refuses the reserved names
  (`production`, the project default, and `dev`) so a stray argument can
  never delete the real branches; non-interactive (`-y`).

Usage:
    uv run python scripts/dev_branch.py reset
    uv run python scripts/dev_branch.py remove <branch-name>

Stdlib only; the `neon` CLI must be installed and authenticated. This script
never prints connection strings or keys (those live in the env files the
taskfile loads).
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import subprocess
import sys
from pathlib import Path

from scripts.worktree_env import read_kv

DEV_BRANCH = "dev"
RESERVED = {"production", "main", DEV_BRANCH}
ENV_PATH = Path("src/voca/.env")


def _say(msg: str) -> None:
    print(msg, file=sys.stderr)


def run_cli(args: list[str], *, check: bool = True) -> subprocess.CompletedProcess[str]:
    """Run a `neon` CLI command from the repo root (its .neon provides context)."""
    proc = subprocess.run(["neon", *args], capture_output=True, text=True, timeout=600)
    if check and proc.returncode != 0:
        _say(f"$ neon {' '.join(args)}")
        _say((proc.stdout + proc.stderr).strip())
        raise SystemExit(f"neon CLI failed: neon {' '.join(args)}")
    return proc


def cmd_reset() -> int:
    """Ensure the dev branch exists, then sync env + migrate + seed."""
    _say("==> ensuring Neon dev branch (copy-on-write clone of production)...")
    # Idempotent: an existing `dev` is checked out, not recreated.
    run_cli(["checkout", DEV_BRANCH, "--create"])
    for task in ("env:sync", "db:migrate", "ensure-dev-user"):
        _say(f"==> uv run task {task}")
        proc = subprocess.run(["uv", "run", "task", task], timeout=1200)
        if proc.returncode != 0:
            raise SystemExit(f"task {task} failed ({proc.returncode})")
    env = read_kv(ENV_PATH)
    # Data API host only (public URL, no credentials), never DATABASE_URL.
    _say(f"==> dev branch ready (Neon Auth: {env.get('NEON_AUTH_BASE_URL', '?')})")
    _say("==> test login: test@test.com / testtest  (frontend: uv run task dev)")
    storage_keys = ("AWS_ENDPOINT_URL_S3", "AWS_REGION", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY")
    if all(env.get(key) for key in storage_keys):
        _say("==> seeding the branch's TTS assets bucket (idempotent)...")
        proc = subprocess.run(["uv", "run", "task", "tts-assets:seed"], timeout=1200)
        if proc.returncode != 0:
            raise SystemExit(f"task tts-assets:seed failed ({proc.returncode})")
    else:
        _say(
            "==> no AWS_* storage env in src/voca/.env; skipping tts-assets:seed "
            "(re-run `uv run task env:sync` and `uv run task tts-assets:seed` after "
            "the bucket is deployed on this branch)"
        )
    return 0


def cmd_remove(name: str) -> int:
    """Delete one database branch; reserved names are refused."""
    if name in RESERVED or not name or name.startswith("-"):
        raise SystemExit(f"refusing to delete reserved branch {name!r}")
    proc = run_cli(["branches", "delete", name, "-y"], check=False)
    combined = (proc.stdout + proc.stderr).lower()
    if proc.returncode != 0:
        # A missing branch is success for the caller (worktree:remove cleanup).
        if "not found" in combined or "does not exist" in combined:
            _say(f"==> branch {name!r} not found; nothing to delete")
            return 0
        _say((proc.stdout + proc.stderr).strip())
        raise SystemExit(f"neon branches delete failed for {name!r}")
    _say(f"==> deleted Neon branch {name!r}")
    return 0


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv:
        _say("usage: dev_branch.py reset | remove <branch-name>")
        return 2
    command, *rest = argv
    if command == "reset" and not rest:
        return cmd_reset()
    if command == "remove" and len(rest) == 1:
        return cmd_remove(rest[0])
    _say("usage: dev_branch.py reset | remove <branch-name>")
    return 2


if __name__ == "__main__":
    sys.exit(main())
