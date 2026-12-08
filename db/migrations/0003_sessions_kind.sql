-- `sessions.kind` distinguishes the one-time guided onboarding conversation
-- from regular tutor sessions (they stream through different agents; a
-- /sessions/end on an onboarding conversation writes the onboarding stamps
-- instead of running the analyst). Ported from the Supabase-era
-- first_run_onboarding migration — dropped from the 0001 port and restored
-- here when the live smoke caught it.
ALTER TABLE public.sessions
    ADD COLUMN kind TEXT NOT NULL DEFAULT 'tutor' CHECK (kind IN ('tutor', 'onboarding'));
