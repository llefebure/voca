"""Single-source env-var defaults, shared by `voca.settings` and `scripts/worktree_env.py`.

Only string defaults live here — no env reads, no settings machinery — so the
Settings model and the env-file generator both derive from this module and a
pytest drift guard (tests/test_settings.py) fails if either side re-hard-codes
a value. `VOCA_LLM_LOG` has no entry: its default is plain "off", typed bool.
"""

ENV_DEFAULTS: dict[str, str] = {
    "LLM_BASE_URL": "http://localhost:11434/v1",
    "LLM_MODEL": "gemma4:31b-cloud",
    "LOGFIRE_SERVICE_NAME": "voca-backend",
    "VOCA_FRONTEND_URLS": "http://localhost:3000,http://127.0.0.1:3000",
}
"""Optional env vars by name, each paired with its default value."""
