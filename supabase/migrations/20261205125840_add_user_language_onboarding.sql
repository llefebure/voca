-- Per-language onboarding: `user_languages.onboarded_at` records which
-- languages the user completed the guided onboarding conversation for.
--
-- The language picker only offers onboarded languages plus an "add new
-- language" entry that runs this flow again for a new pick, so the stamp is
-- the source of truth for what appears there. `profiles.onboarded_at` remains
-- the global first-onboarding marker (chat gating).
ALTER TABLE public.user_languages ADD COLUMN onboarded_at TIMESTAMPTZ;

-- Existing users completed the (single) guided onboarding for the languages
-- they already have rows for: stamp them with the profile's completion time.
UPDATE public.user_languages ul
SET onboarded_at = p.onboarded_at
FROM public.profiles p
WHERE p.id = ul.user_id
  AND p.onboarded_at IS NOT NULL
  AND ul.onboarded_at IS NULL;
