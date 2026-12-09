"""Vercel entrypoint for the FastAPI service.

The backend lives in the repo's ``src/`` layout (``src/voca/main.py``), which
local tooling imports as the installed ``voca`` package. Vercel's Python
runtime loads this file directly from the service root, so put ``src/`` on
``sys.path`` before re-exporting the ASGI app.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))

from voca.main import app  # noqa: E402

__all__ = ["app"]
