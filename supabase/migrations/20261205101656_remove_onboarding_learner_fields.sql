-- Remove the onboarding wizard's self-assessed learner fields: the
-- user_languages level/goals/interests columns and the profiles.onboarded_at
-- wizard stamp (its only writer and its only reader — the chat page's
-- redirect gate — both go with the wizard).
--
-- Learner context (interests, approximate level, aims) is instead inferred
-- unstructured from the conversation itself: the tutor reads the per-learner
-- memory notebook (src/voca PROMPTS tutor.md), and the post-session analyst
-- consolidates each session into it. profiles stays as-is (identity +
-- target_language pointer) for future preference fields.

ALTER TABLE public.user_languages
    DROP COLUMN level,
    DROP COLUMN goals,
    DROP COLUMN interests;

ALTER TABLE public.profiles
    DROP COLUMN onboarded_at;
