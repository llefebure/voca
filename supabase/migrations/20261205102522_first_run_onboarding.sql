-- First-run onboarding markers: the redesigned onboarding (post-signup)
-- consists of a language pick plus one guided conversation with the onboarding
-- agent, and needs two schema pieces:
--
-- * the `profiles.target_language` pointer doubles as the "language selected"
--   marker: NULL until the /onboarding picker writes it. New profiles rows
--   (the on_auth_user_created trigger) start NULL; the chat page routes
--   NULL-pointer users to the picker. DROP DEFAULT alongside NOT NULL so no
--   row can silently carry an unchosen language.
-- * `sessions.kind` distinguishes the one-time guided onboarding conversation
--   from regular tutor sessions (they stream through different agents, and a
--   /sessions/end on it writes the stamp instead of running the analyst).
--
-- `profiles.onboarded_at` (the onboarding-conversation stamp) already exists
-- via the baseline — the wizard fields around it were dropped in
-- 20261205101656, but the column itself stays: the onboarding agent's
-- `finish_onboarding` tool (or a manual end of the onboarding conversation)
-- writes it, and its NULL state keeps the learner in onboarding mode.

ALTER TABLE public.profiles
    ALTER COLUMN target_language DROP DEFAULT,
    ALTER COLUMN target_language DROP NOT NULL;

ALTER TABLE public.sessions
    ADD COLUMN kind TEXT NOT NULL DEFAULT 'tutor' CHECK (kind IN ('tutor', 'onboarding'));
