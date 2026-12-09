# Production Deploy Task Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `uv run task production:deploy`, a repeatable one-command production deploy (migrations, idempotent TTS bucket seed, Vercel production deploy).

**Architecture:** A small `scripts/hosted_tts_seed.py` mirrors `scripts/hosted_migrate.py`: it applies the branch's `neon.ts` policy, pulls the target branch's env into the gitignored `.env.neon-scratch`, runs the existing `scripts/tts_assets.py` with that env, and removes the scratch file. Taskfile tasks compose the existing `production:migrate`, the new seed step, and `vercel deploy --prod`.

**Tech Stack:** Taskfile, Python 3.14 stdlib + `scripts.worktree_env.read_kv`, Neon CLI, Vercel CLI.

**Spec:** the approved design in this conversation (one-command prod deploy; no env-var or auth-domain management).

## Global Constraints

- Run tasks from the repo root with `uv run task <name>`; backend env comes from Taskfile `dotenv:` entries.
- Never print connection strings or keys; the scratch env is `.env.neon-scratch` (gitignored) and must be removed.
- Production branch is `production`; do not change the checkout's pinned branch.
- Use `uv run python scripts/...` for Python entrypoints; package imports stay package-absolute.
- Keep the existing `production:migrate` behavior unchanged.

## Review Focus

- Seeder must run against the *target branch's* env, not the checkout's dev env — test asserts the pulled env is passed to the seeder.
- Scratch env must be removed on both success and failure — tests assert cleanup on both paths.
- A failing `neon` command must stop the task before any deploy — `_run` exits non-zero on CLI failure.
- Seeder exit code must propagate — test asserts a non-zero seeder return reaches the caller.
- The deploy task must not run when an earlier step fails — Taskfile's default fail-fast command sequencing.

---

### Task 1: Production TTS seed script

**Files:**
- Create: `scripts/hosted_tts_seed.py`
- Test: `tests/test_hosted_tts_seed.py`

**Interfaces:**
- Consumes: `scripts.worktree_env.read_kv(path) -> dict[str, str]`; `scripts/tts_assets.py` CLI (idempotent seeder); `neon config apply --branch <name> --no-env-pull -y`; `neon env pull --branch <name> --file <path>`.
- Produces: `main(argv: list[str] | None = None) -> int` (defaults to `sys.argv[1:]`); `SCRATCH = Path(".env.neon-scratch")`; exit 2 on usage errors, seeder's exit code otherwise.

- [ ] **Step 1: Write the failing tests** in `tests/test_hosted_tts_seed.py`:

```python
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from scripts import hosted_tts_seed


def test_usage_requires_one_branch(capsys):
    assert hosted_tts_seed.main([]) == 2
    assert "usage:" in capsys.readouterr().err


def test_seed_uses_branch_env_and_cleans_scratch(monkeypatch, tmp_path):
    scratch = tmp_path / ".env.neon-scratch"
    scratch.write_text("AWS_REGION=us-test-1\n")
    monkeypatch.setattr(hosted_tts_seed, "SCRATCH", scratch)
    neon_calls: list[list[str]] = []
    monkeypatch.setattr(hosted_tts_seed, "_run", lambda args: neon_calls.append(args))
    seen: dict[str, object] = {}

    def fake_run(cmd, **kwargs):
        seen["cmd"] = cmd
        seen["env"] = kwargs["env"]
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(hosted_tts_seed.subprocess, "run", fake_run)
    assert hosted_tts_seed.main(["production"]) == 0
    assert neon_calls == [
        ["config", "apply", "--branch", "production", "--no-env-pull", "-y"],
        ["env", "pull", "--branch", "production", "--file", str(scratch)],
    ]
    assert seen["cmd"] == ["uv", "run", "python", "scripts/tts_assets.py"]
    assert seen["env"]["AWS_REGION"] == "us-test-1"
    assert not scratch.exists()


def test_seed_failure_propagates_and_cleans_scratch(monkeypatch, tmp_path):
    scratch = tmp_path / ".env.neon-scratch"
    scratch.write_text("AWS_REGION=us-test-1\n")
    monkeypatch.setattr(hosted_tts_seed, "SCRATCH", scratch)
    monkeypatch.setattr(hosted_tts_seed, "_run", lambda args: None)
    monkeypatch.setattr(
        hosted_tts_seed.subprocess,
        "run",
        lambda cmd, **kwargs: subprocess.CompletedProcess(cmd, 1),
    )
    assert hosted_tts_seed.main(["production"]) == 1
    assert not scratch.exists()
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_hosted_tts_seed.py -q`
Expected: FAIL (module `scripts.hosted_tts_seed` does not exist)

- [ ] **Step 3: Implement `scripts/hosted_tts_seed.py`** with the interface above: `_run` wraps `neon` (capturing output, `SystemExit` on failure), `main` applies the policy, pulls env, runs the seeder with `read_kv` merged into a copy of `os.environ`, and removes `SCRATCH` in `finally`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_hosted_tts_seed.py -q`
Expected: 3 passed

- [ ] **Step 5: Commit**

```bash
git add scripts/hosted_tts_seed.py tests/test_hosted_tts_seed.py
git commit -m "feat: seed a named Neon branch's TTS bucket"
```

### Task 2: Taskfile production deploy command

**Files:**
- Modify: `Taskfile.yml` (add `production:tts-assets:seed` and `production:deploy` next to `production:migrate`)

**Interfaces:**
- Consumes: `scripts/hosted_tts_seed.py` from Task 1; existing `production:migrate` task; Vercel CLI.
- Produces: `uv run task production:tts-assets:seed` and `uv run task production:deploy` (migrate → seed → `vercel deploy --prod --yes`).

- [ ] **Step 1: Add the tasks** to `Taskfile.yml`:

```yaml
  production:tts-assets:seed:
    desc: Provision the production TTS bucket and seed the three checkpoint files (idempotent)
    cmds:
      - uv run python scripts/hosted_tts_seed.py production

  production:deploy:
    desc: Migrate production, seed its TTS bucket, and deploy to Vercel production
    cmds:
      - task: production:migrate
      - task: production:tts-assets:seed
      - npx --yes vercel@latest deploy --prod --yes
```

- [ ] **Step 2: Verify task wiring**

Run: `uv run task --dry production:deploy`
Expected: prints the migration, seed, and Vercel deploy commands in order (no execution).

- [ ] **Step 3: Verify the seed task against real production (idempotent)**

Run: `uv run task production:tts-assets:seed`
Expected: bucket policy applies; all three manifest entries report `=` (already present); exit 0; `.env.neon-scratch` absent afterward.

- [ ] **Step 4: Commit**

```bash
git add Taskfile.yml
git commit -m "feat: add one-command production deploy"
```

### Task 3: Document the command

**Files:**
- Modify: `AGENTS.md` (Commands table + Deployment section)
- Modify: `README.md` (Deploy section)

- [ ] **Step 1: Add `uv run task production:deploy`** to the AGENTS.md command table and mention the one-command deploy in the Deployment section, including that env vars/trusted domains remain one-time setup.

- [ ] **Step 2: Add one line to README.md's Deploy section** pointing at the task.

- [ ] **Step 3: Run the full offline gate**

Run: `uv run task check`
Expected: exit 0; 183+ backend tests pass, ruff clean, frontend typecheck/lint/tests pass.

- [ ] **Step 4: Commit**

```bash
git add AGENTS.md README.md
git commit -m "docs: document the production deploy task"
```
