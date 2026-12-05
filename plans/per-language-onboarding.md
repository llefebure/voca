# Per-language onboarding

Status: revised (2026-12-05). Original shape: one guided onboarding before the
app opens (profiles.onboarded_at). This revision: every language gets its own
guided onboarding, and the language picker only offers onboarded languages.

## Model

- `user_languages.onboarded_at` (new, migration `add_user_language_onboarding`)
  is the per-language onboarding stamp. "Onboarded onto X" = the row exists
  with `onboarded_at` set.
- Backfill: existing users who completed the single guided onboarding
  (`profiles.onboarded_at` set) get every existing `user_languages` row for
  theirs stamped with it.
- `profiles.target_language` is only ever an onboarded language: the pointer
  switches at onboarding *completion* (never at the pick), so an abandoned or
  in-flight add-onboarding can never strand the user on an un-onboarded
  language.
- `profiles.onboarded_at` stays the global "onboarded at least once" marker —
  it gates the first chat visit (`/sessions/start` onboarding kind, chat-page
  redirect) exactly as before.

## Flow

1. The sidebar language picker lists only onboarded languages (checkbox =
   active one) plus an "Add new language…" item that routes to `/onboarding`.
2. `/onboarding` shows the picker: supported languages minus already-onboarded
   ones (enables), known upcoming ones disabled ("Coming soon"), first-run and
   add-mode share the page (heading reflects which).
3. Pick → `POST /onboarding/start {language}` → guided conversation (modal).
   Starting stamps `user_languages` (last_practiced_at, no pointer, no
   onboarded_at) and creates the onboarding session for that language.
4. The agent's `finish_onboarding` (or a bail-out via `/sessions/end`) runs
   `complete_onboarding`, which — idempotently — stamps
   `user_languages.onboarded_at`, sets `profiles.onboarded_at`, and switches
   `profiles.target_language` to the session's language. The context refreshes
   on the handoff, and the language appears in the picker.

## Backend contract (`/onboarding/start`)

- Rejoin-first: an active onboarding session of the user always wins (body or
  no body) — reload/double-click rejoin unchanged.
- No open session + no body → `404` (the page falls back to the picker). This
  replaced the old 409 on completed onboarding: completed users may now land
  here legitimately to add a language.
- With a language: supported check (400), per-language already-onboarded check
  (409), then row stamp + session creation. No `profiles` writes (the pointer
  moves at completion).

## Out of scope

- Re-onboarding an already-onboarded language (picker never offers it; the
  endpoint 409s), resetting onboarding, per-language level/goals columns
  (user_languages.level/goals/interests already exist unused).
