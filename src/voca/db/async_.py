"""The one spelling for executing a blocking supabase-py query.

supabase-py calls are blocking HTTP requests; running one on the event loop
would stall every concurrent learner stream. Every function in `voca.db` ends
its query chain with `await run_db(query)` — nothing else in the codebase
threads DB calls manually (the old main.py spellings `await db(...)` and bare
`asyncio.to_thread(fn, ...)` both unify onto this helper).
"""

import asyncio
from typing import Any


async def run_db(query: Any):
    """Await one (`supabase.table(...)...`) query, executing it off the event loop."""
    return await asyncio.to_thread(query.execute)
