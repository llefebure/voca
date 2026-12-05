# Prompts as markdown files

Move the substantial multi-line rule blocks of agent prompt prose out of Python
string literals into markdown files under `src/voca/prompts/`, one subdirectory
per agent (`tutor/`, `analyst/`). Prompt assembly (choosing blocks, rendering
dynamic data) and short fragments stay in code. **No placeholder/substitution
convention** (`{{var}}` + `.replace`): where dynamic values were embedded
mid-sentence (tutor persona), the prompt is restructured so values arrive as a
labeled `LEARNER PROFILE:` data block the prose refers to.

Refined during review (no byte-for-byte equivalence with the old strings
required): **single-line / fragmentary blocks are not files** — one-line
headers (e.g. `REVIEW CARDS (weave in when natural):`), the analyst's identity
and RECAP/PROFILE sentences, and the translator's one-line instruction stay in
the Python assembly. Only blocks that read as standalone documents earn a file.

## Loader

`src/voca/prompts/__init__.py` — `load(*path)` with `functools.cache`, backed by
`importlib.resources.files("voca.prompts")`, rstrips trailing newlines. No
templating, no new dependency; a missing file is a loud `FileNotFoundError`.
`md` files are packaged because `uv_build` ships everything inside the module
directory (verified with `uv build` + wheel listing).

## Files

- `README.md` — documents the convention.
- `tutor/tutor.md` — static core (persona, conversational rules, casual mode,
  review words, SIDE PANEL rules + TWO HARD RULES, MEMORY block). Persona
  reworded to reference the LEARNER PROFILE block.
- `analyst/new-cards.md` (1.), `fsrs-rubric.md` (2.), `memory.md` (5.) — the
  substantial rule blocks. Section numbers stay inside the files.

In code (fragments): the conditional current-panel rules prose and the
`REVIEW CARDS` header in `tutor_agent.py`; the analyst's identity plus the
RECAP/PROFILE sections in `post_session_agent.py`; the translator's one-line
instructions in `main.py`; tool docstrings and tool acks everywhere.

## Code changes

- `tutor_agent.py` — `tutor_system_prompt()` keeps signature/logic; the static
  core from `load("tutor", "tutor.md")`, dynamic data (`LEARNER PROFILE:`,
  current panel incl. its rules prose, due cards incl. header) built in code;
  blocks joined with `\n\n`.
- `post_session_agent.py` — delete `NEW_CARDS_RULES`/`FSRS_RUBRIC`/
  `MEMORY_CONSOLIDATION`; instructions = identity + RECAP/PROFILE sections
  inline, interleaved with the three loaded rule blocks.
  `post_session_instructions()` (per-turn data injection) stays in Python.
- `main.py` — translator instructions back to the inline one-liner.
- `tests/test_agents.py` — rule-block assertions read the markdown via
  `voca.prompts.load`; behavior tests unchanged; new test asserting every
  prompt file resolves via `load()` and is non-empty.

## Verification

`uv run task test`, `uv run ruff check .`, `uv run task check:frontend`,
wheel check via `uv build`; optionally `uv run task test:all` with Ollama up.
