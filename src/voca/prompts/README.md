# Agent prompts

The **substantial, multi-line rule blocks** of agent prompt prose live here as
markdown, one subdirectory per agent (`tutor/`, `analyst/`). Each file contains
exactly the text the model is given — no extra headings, no templating, no
`{{placeholders}}` (a missing value is safer to hear from the model than to
invent via substitution). A block earns a file when it reads as a document an
editor would review in isolation; short fragments (one-line headers, single
sentences, the translator's one-line instruction) are deliberately **not**
files — they stay in the Python assembly in the agent modules
(`agents/tutor_agent.py`, `agents/post_session_agent.py`, `main.py`).

Rules of the convention:

- **Prose here, data in code.** Anything that varies per request (learner
  profile, transcript, due cards, the panel currently on screen) is injected as
  a labeled data block by the Python assembly; a file may reference such a
  block ("in the LEARNER PROFILE below") but never embeds its values.
- **Never a Python string** for these blocks: agents load them with
  `from voca.prompts import load` (e.g. `load("tutor", "tutor.md")`). The loader
  strips trailing newlines only — separators *between* blocks are added by the
  Python assembly, so keep a file's internal blank lines when editing.
- Tests (`tests/test_agents.py`) assert the rule blocks stay prompt-visible via
  `load()`; update them together with the files.
- `README.md` itself is documentation, never sent to a model.
