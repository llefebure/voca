"""Offline env-sync preservation tests (fake secrets only, no Neon CLI)."""

from scripts import worktree_env


def test_write_env_files_preserves_api_key_and_custom_llm_lines(tmp_path, monkeypatch):
    env_path = tmp_path / "src/voca/.env"
    monkeypatch.setattr(worktree_env, "ENV_PATH", env_path)
    monkeypatch.setattr(worktree_env, "FRONTEND_ENV_PATH", tmp_path / "frontend/.env.local")
    monkeypatch.setattr(worktree_env, "PORTS_ENV_PATH", tmp_path / ".worktree.env")

    worktree_env.write_kv(
        env_path,
        [
            ("OLLAMA_API_KEY", "fake-ollama-key"),
            ("LLM_BASE_URL", "http://localhost:11434/v1"),
            ("LLM_MODEL", "local-custom-model"),
            ("LOGFIRE_SERVICE_NAME", "custom-service"),
            ("UNRELATED_LOCAL_VALUE", "discard-me"),
        ],
    )
    neon_env = {
        "DATABASE_URL": "postgresql://user:pass@db.example/voca",
        "DATABASE_URL_UNPOOLED": "postgresql://user:pass@db.example/voca",
        "NEON_AUTH_BASE_URL": "https://auth.example",
        "NEON_AUTH_JWKS_URL": "https://auth.example/jwks.json",
        "NEON_DATA_API_URL": "https://data.example",
    }

    worktree_env.write_env_files(11000, 11001, "worktree-test", neon_env)
    generated = worktree_env.read_kv(env_path)

    assert generated["OLLAMA_API_KEY"] == "fake-ollama-key"
    assert generated["LLM_BASE_URL"] == "http://localhost:11434/v1"
    assert generated["LLM_MODEL"] == "local-custom-model"
    assert generated["LOGFIRE_SERVICE_NAME"] == "custom-service"
    assert "UNRELATED_LOCAL_VALUE" not in generated
    assert "OLLAMA_API_KEY" not in worktree_env.ENV_DEFAULTS
    assert env_path.read_text().splitlines().count("OLLAMA_API_KEY=fake-ollama-key") == 1
