"""Seed one named Neon branch's TTS bucket (e.g. production) in one shot.

Mirrors ``scripts/hosted_migrate.py``: the checkout's env files belong to its
own branch, so the target branch's env is pulled into a gitignored scratch
file, ``scripts/tts_assets.py`` runs with those variables, and the scratch
file is removed. The branch's ``neon.ts`` policy is applied first so the
bucket exists before seeding. Secrets never leave the scratch file.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.worktree_env import read_kv

SCRATCH = Path(".env.neon-scratch")


def _say(msg: str) -> None:
    print(msg, file=sys.stderr)


def _run(args: list[str]) -> None:
    """Run one neon CLI command, exiting with its output on failure."""
    proc = subprocess.run(["neon", *args], capture_output=True, text=True, timeout=600)
    if proc.returncode != 0:
        _say((proc.stdout + proc.stderr).strip())
        raise SystemExit(f"neon CLI failed: {' '.join(args)}")


def main(argv: list[str] | None = None) -> int:
    """Apply the branch policy, pull its env, and seed its TTS bucket."""
    argv = list(sys.argv[1:] if argv is None else argv)
    if len(argv) != 1 or not argv[0] or argv[0].startswith("-"):
        _say("usage: hosted_tts_seed.py <branch-name>")
        return 2
    branch = argv[0]
    try:
        _say(f"==> ensuring neon.ts policy on {branch!r}")
        _run(["config", "apply", "--branch", branch, "--no-env-pull", "-y"])
        _say(f"==> pulling {branch!r} env")
        _run(["env", "pull", "--branch", branch, "--file", str(SCRATCH)])
        env = os.environ.copy()
        env.update(read_kv(SCRATCH))
        proc = subprocess.run(
            ["uv", "run", "python", "scripts/tts_assets.py"],
            env=env,
            timeout=1800,
        )
    finally:
        SCRATCH.unlink(missing_ok=True)
    return proc.returncode


if __name__ == "__main__":
    sys.exit(main())
