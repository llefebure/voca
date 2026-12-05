# Onboarding: language pick + one guided conversation

## The flow

1. **Sign up** (unchanged auth page) → profiles row exists (trigger) with
   `target_language = NULL` and `onboarded_at = NULL`.
2. **Language pick** — the chat page's gate routes NULL-pointer users to
   `/onboarding`, a single screen of language buttons ("coming soon" ones
   disabled). Continue writes the pointer (`POST /onboarding/start`) and
   navigates to `/?session=<onboarding session id>`.
3. **Guided conversation** — the chat page shows the (server-written) greeting
   from the **onboarding agent**: a proactive guide that covers goals, then
   interests (level observed along the way), seeding the shared per-learner
   memory notebook (`{user_id}/{language}/main/…`) as it goes. It ends by
   calling `finish_onboarding`, which stamps `profiles.onboarded_at`, completes
   the session, and streams an `onboarding_complete` event; the page then
   yields to the normal tutor (next message starts a regular session).
4. Sessions run the onboarding agent while the session row carries
   `kind='onboarding'`; `/sessions/start` creates that kind exactly while
   `onboarded_at` is NULL, so a pending user always lands in guided mode. A
   manual end of an onboarding session finalizes onboarding too (no analyst,
   no cards, no recap — it is a meta-conversation).

## Why the pointer is the marker

Re-adding a separate "language selected?" flag was unnecessary: `NULL
profiles.target_language` *is* "not picked yet" (every consumer already falls
back to `DEFAULT_LANGUAGE`). The stamp for "conversation concluded" is
`profiles.onboarded_at`. Both live in the `first_run_onboarding` migration.

## Who writes memory

Only the analyst (post-session) and the **onboarding agent** (during its
conversation, via the same `Memory` capability, same namespace, full
read/write — the harness's proactive-save guidance is right for onboarding).
The tutor stays read-only.

## Decisions / defaults

- Greeting is a canned, instant server-written transcript row (no LLM round
  trip at session start); it plays back through the normal restore path.
- Handoff clears the thread client-side on `onboarding_complete` once the
  stream settles; a missed event self-heals (stamp is server-side, next visit
  starts a normal session).
- Onboarding sessions appear in History like any session (no recap — the recap
  page tolerates null).
- Leak-capture tool-call support is parametrized by tool set
  (`parse_tool_leak`/`execute_leaked`), so the onboarding agent's
  `finish_onboarding` gets the same gemma-leak protection as the tutor's
  panel tools.
