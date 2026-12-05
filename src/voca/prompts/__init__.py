"""Agent prompt markdown files — the single source of static prompt prose.

Every agent's static system-prompt / instruction-rule text lives in the
`.md` files beside this package (see `README.md` for the convention): the
model reads the file text as-is, with no templating or substitution —
dynamic data (profiles, transcripts, due cards, panel state) is injected as
labeled blocks by the Python assembly code in the agent modules.
"""

from functools import cache
from importlib import resources


@cache
def load(*path: str) -> str:
    """Load a prompt markdown file: `load("tutor", "tutor.md")`."""
    return resources.files("voca.prompts").joinpath(*path).read_text(encoding="utf-8").rstrip("\n")
