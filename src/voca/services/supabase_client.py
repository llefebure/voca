"""The shared Supabase client for all app-data access.

Module-level singleton, built at import (construction timing unchanged —
only the source of the values moved to `voca.settings`). A missing env pair
surfaces as a settings `ValidationError` at that same first `get_settings()`
call; `tests/conftest.py` pre-seeds the two names for offline tests.
"""

from supabase import Client, create_client
from voca.settings import get_settings

_settings = get_settings()

# Service role key: the backend does admin tasks (bypasses RLS on the tables).
supabase: Client = create_client(
    _settings.supabase_url,
    _settings.supabase_service_role_key,
)
