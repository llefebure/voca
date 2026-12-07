"""Voca's data-access layer: one client, per-table query modules.

Module map:
- client.py — the single construction point for the Supabase client, fed by
  `voca.settings.get_settings()`; resolved lazily via `get_client()`.
- async_.py — `run_db()`, the one spelling for executing a blocking PostgREST
  call off the event loop.
- profiles.py / sessions.py / transcripts.py / cards.py / user_languages.py —
  per-table query functions (added as the helpers migrate out of main.py).

The transaction policy (multi-step writes are autocommit, non-atomic by
decision) is documented in detail in this package's own docstring once the
multi-step flows land here.
"""
