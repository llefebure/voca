"""The single construction point for Voca's Supabase app-data client.

Built lazily, on first use, from `voca.settings.get_settings()` — importing
this module never touches the environment, so no import-order tricks are
needed anywhere (tests included). A missing required env pair (`SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY`) still fails loudly: `get_settings()` raises a
pydantic `ValidationError` the first time a client is actually needed.

Every `voca.db` module resolves the client through `get_client()` at call
time, which is also the test seam: tests monkeypatch the `_client` module
attribute (the `fake_supabase` fixture does exactly that) and every query
then runs against the injected fake.
"""

from supabase import Client, create_client
from voca.settings import get_settings

_client: Client | None = None


def get_client() -> Client:
    """The process-wide Supabase client, constructed on first call."""
    global _client
    if _client is None:
        settings = get_settings()
        # Service-role key on purpose: the backend does admin tasks (bypasses RLS).
        _client = create_client(
            settings.supabase_url,
            settings.supabase_service_role_key,
        )
    return _client
