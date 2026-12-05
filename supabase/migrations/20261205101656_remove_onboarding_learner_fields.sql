-- Remove the onboarding wizard's self-assessed learner fields: the
-- user_languages level/goals/interests columns. Learner details (interests,
-- approximate level, aims) are instead inferred unstructured from the
-- conversation itself: the per-learner memory notebook (shared by the tutor,
-- the onboarding agent, and the post-session analyst).
--
-- profiles keeps every column: the onboarding flow is not gone, it was
-- redesigned — the target_language pointer + the onboarded_at stamp stay.

ALTER TABLE public.user_languages
    DROP COLUMN level,
    DROP COLUMN goals,
    DROP COLUMN interests;