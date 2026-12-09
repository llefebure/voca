from __future__ import annotations

import subprocess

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


def test_env_pull_failure_cleans_scratch(monkeypatch, tmp_path):
    scratch = tmp_path / ".env.neon-scratch"
    scratch.write_text("stale credentials\n")
    monkeypatch.setattr(hosted_tts_seed, "SCRATCH", scratch)

    def fail_pull(args):
        if args[:2] == ["env", "pull"]:
            raise SystemExit("pull failed")

    monkeypatch.setattr(hosted_tts_seed, "_run", fail_pull)
    with pytest.raises(SystemExit):
        hosted_tts_seed.main(["production"])

    assert not scratch.exists()


def test_env_read_failure_cleans_scratch(monkeypatch, tmp_path):
    scratch = tmp_path / ".env.neon-scratch"
    scratch.write_text("stale credentials\n")
    monkeypatch.setattr(hosted_tts_seed, "SCRATCH", scratch)
    monkeypatch.setattr(hosted_tts_seed, "_run", lambda args: None)

    def fail_read(_path):
        raise OSError("unreadable env")

    monkeypatch.setattr(hosted_tts_seed, "read_kv", fail_read)
    with pytest.raises(OSError, match="unreadable env"):
        hosted_tts_seed.main(["production"])

    assert not scratch.exists()
