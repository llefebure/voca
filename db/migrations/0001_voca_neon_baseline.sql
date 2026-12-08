-- Voca's Neon baseline: the whole schema in one migration, ported from the
-- Supabase era (supabase/migrations/* — squashed pre-Neon history).
--
-- Ported for Neon (Managed Better Auth + Data API):
--
-- * user identity lives in `neon_auth.user` (Managed Better Auth), whose
--   `id` is a UUID — neon_auth's uuid replaces Supabase's `auth.users(id)`
--   as the FK target (ON DELETE CASCADE keeps the old
--   auth.users-deletes-everything behavior), and every user-id column stays
--   UUID exactly as in the Supabase era.
-- * Row-Level Security policies keep `auth.uid()` (the Data API installs the
--   same-named helper: the JWT `sub` parsed as a UUID).
-- * the profile auto-creation trigger fires on `neon_auth.user` inserts
--   instead of Supabase's `auth.users`.
-- * `updated_at` uses a plain trigger function (the Supabase-only
--   `extensions.moddatetime` helper is not assumed to exist on Neon).
-- * Data API roles: `authenticated` gets the table privileges the Data API's
--   default privileges provide; row access is decided by RLS. The memory
--   tables stay backend-only (RLS enabled with no policies + revoked from
--   every API role).

-- ============================================================================
-- Migration ledger (replaces the Supabase CLI's schema_migrations table)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- Language governance (unchanged from the Supabase era: es + fr)
-- ============================================================================

CREATE DOMAIN public.language_code AS TEXT CHECK (VALUE IN ('es', 'fr'));

-- ============================================================================
-- Tables — neon_auth.user.id is UUID, so every user-id column stays UUID
-- ============================================================================

-- Identity + pointers only: the target-language pointer (what the user lands
-- on) and the onboarding stamp (NULL = not finished; the chat page gates on
-- it). Rows are created lazily by the backend's `ensure_profile` (the JWT
-- verifier upserts on first sight — the Managed Auth's `neon_auth.user`
-- table is off-limits for triggers); `neon_auth.user` deletion CASCADEs here
-- and onward, replacing the old auth.users cascade.
CREATE TABLE public.profiles (
    id UUID PRIMARY KEY REFERENCES neon_auth.user(id) ON DELETE CASCADE,
    target_language public.language_code,
    onboarded_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
    start_time TIMESTAMPTZ DEFAULT now(),
    end_time TIMESTAMPTZ,
    language public.language_code NOT NULL DEFAULT 'es',
    recap JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per chat turn (speaker user|tutor) and per structured UI event
-- (speaker 'system', text '', payload carrying the event kind/data — panel
-- state replays from these payload rows). Written by the backend only.
CREATE TABLE public.transcripts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
    speaker TEXT NOT NULL CHECK (speaker IN ('user', 'tutor', 'system')),
    text TEXT NOT NULL,
    payload JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- FSRS review cards. fsrs_data holds the current card state only (fsrs v6
-- keeps no counters); graded history lives in card_reviews. Written by the
-- backend only (the analyst harvest).
CREATE TABLE public.cards (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('word', 'phrase', 'correction', 'grammar')),
    front TEXT NOT NULL,
    back TEXT NOT NULL,
    source_sentence TEXT,
    fsrs_data JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(fsrs_data) = 'object'),
    last_review TIMESTAMPTZ,
    next_review TIMESTAMPTZ,
    language public.language_code NOT NULL DEFAULT 'es',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Append-only FSRS review log (one row per graded review, written by
-- /sessions/end); language is denormalized so progress metrics filter without
-- a join. session_id is nullable: ON DELETE SET NULL keeps the log intact
-- when a session is removed.
CREATE TABLE public.card_reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    card_id UUID NOT NULL REFERENCES public.cards(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    language public.language_code NOT NULL,
    rating INT NOT NULL CHECK (rating BETWEEN 1 AND 4), -- FSRS: 1=Again 2=Hard 3=Good 4=Easy
    reviewed_at TIMESTAMPTZ NOT NULL,
    session_id UUID REFERENCES public.sessions(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Per-language learner context: last_practiced_at drives the
-- practiced-languages ordering; onboarded_at is the per-language onboarding
-- stamp that decides what the language picker lists. One row per
-- (user, language) — the one table the browser still writes (via the Data
-- API upsert).
CREATE TABLE public.user_languages (
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    language public.language_code NOT NULL,
    last_practiced_at TIMESTAMPTZ,
    onboarded_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, language)
);

-- ============================================================================
-- Indexes — the app's query shapes
-- ============================================================================

CREATE INDEX idx_sessions_user_id ON public.sessions(user_id);
CREATE INDEX idx_sessions_user_language ON public.sessions(user_id, language);
CREATE INDEX idx_transcripts_session_created ON public.transcripts(session_id, created_at);
CREATE INDEX idx_cards_user_language_due ON public.cards(user_id, language, next_review);
CREATE INDEX idx_cards_user_created_at ON public.cards(user_id, created_at);
CREATE INDEX idx_card_reviews_user_language_at ON public.card_reviews(user_id, language, reviewed_at);
CREATE INDEX idx_card_reviews_session_id ON public.card_reviews(session_id);
CREATE INDEX idx_card_reviews_card_id ON public.card_reviews(card_id);

-- ============================================================================
-- Row Level Security — every policy targets `authenticated` with an
-- auth.uid() match (the Data API verifies the Neon Auth JWT, and its
-- auth.uid() helper parses the `sub` claim's UUID — same shape as Supabase's).
-- The backend connects as the owner role, which bypasses RLS entirely,
-- exactly as the Supabase service role did.
-- ============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transcripts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.card_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_languages ENABLE ROW LEVEL SECURITY;

-- No INSERT policy: profiles rows are created by the on_auth_user_created
-- trigger; no DELETE policy: neon_auth.user deletion cascades.
CREATE POLICY "profiles_select_own" ON public.profiles
    FOR SELECT TO authenticated
    USING ((SELECT auth.uid() = id));

CREATE POLICY "profiles_update_own" ON public.profiles
    FOR UPDATE TO authenticated
    USING ((SELECT auth.uid() = id))
    WITH CHECK ((SELECT auth.uid() = id));

-- No INSERT policy: sessions are created by the backend only.
CREATE POLICY "sessions_select_own" ON public.sessions
    FOR SELECT TO authenticated
    USING ((SELECT auth.uid() = user_id));

CREATE POLICY "sessions_update_own" ON public.sessions
    FOR UPDATE TO authenticated
    USING ((SELECT auth.uid() = user_id))
    WITH CHECK ((SELECT auth.uid() = user_id));

-- No INSERT policy: transcripts are backend-written, so browser clients can
-- never fabricate speaker='tutor' rows.
CREATE POLICY "transcripts_select_own" ON public.transcripts
    FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1
            FROM public.sessions
            WHERE
                sessions.id = transcripts.session_id
                AND sessions.user_id = (SELECT auth.uid())
        )
    );

-- The Library page deletes cards from the browser; the analyst harvest inserts.
CREATE POLICY "cards_select_own" ON public.cards
    FOR SELECT TO authenticated
    USING ((SELECT auth.uid() = user_id));

CREATE POLICY "cards_update_own" ON public.cards
    FOR UPDATE TO authenticated
    USING ((SELECT auth.uid() = user_id))
    WITH CHECK ((SELECT auth.uid() = user_id));

CREATE POLICY "cards_delete_own" ON public.cards
    FOR DELETE TO authenticated
    USING ((SELECT auth.uid() = user_id));

-- No INSERT policy: review rows are appended by the backend only (append-only
-- log; users see them but never write).
CREATE POLICY "card_reviews_select_own" ON public.card_reviews
    FOR SELECT TO authenticated
    USING ((SELECT auth.uid() = user_id));

-- The one table the browser still inserts to (onboarding/profile rows).
CREATE POLICY "user_languages_select_own" ON public.user_languages
    FOR SELECT TO authenticated
    USING ((SELECT auth.uid() = user_id));

CREATE POLICY "user_languages_insert_own" ON public.user_languages
    FOR INSERT TO authenticated
    WITH CHECK ((SELECT auth.uid() = user_id));

CREATE POLICY "user_languages_update_own" ON public.user_languages
    FOR UPDATE TO authenticated
    USING ((SELECT auth.uid() = user_id))
    WITH CHECK ((SELECT auth.uid() = user_id));

-- ============================================================================
-- Touches — replaced `extensions.moddatetime` with a portable trigger
-- ============================================================================

CREATE FUNCTION public.touch_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    new.updated_at = now();
    RETURN new;
END;
$$;

CREATE TRIGGER profiles_updated_at
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.touch_updated_at();

-- ============================================================================
-- Data API roles: the Data API's default privileges already grant
-- `authenticated` usage/CRUD in `public`; assert them here so the guarantee
-- does not depend on when Auth/Data API was enabled relative to this
-- migration. `anonymous` gets nothing (every table is RLS-gated).
-- ============================================================================

GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

-- ============================================================================
-- Persistent agent memory (pydantic-ai-harness `Memory` + `PostgresMemoryStore`).
-- One notebook per learner per language, written by the backend only: RLS on
-- with no policies (denies every API role) and revoked from the Data API
-- roles — the owner-role backend connection bypasses RLS.
-- ============================================================================

CREATE TABLE public.agent_memory (
    path TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    version BIGINT NOT NULL DEFAULT 1,
    last_operation_id TEXT,
    write_metadata JSONB
);

CREATE INDEX agent_memory_path_idx ON public.agent_memory (path COLLATE "C");

-- Optimistic-compare-and-swap receipts: `write_memory` retries and replays are
-- idempotent per (run, tool call) without double-appending.
CREATE TABLE public.agent_memory_operations (
    id TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    version TEXT,
    existed BOOLEAN NOT NULL,
    completed BOOLEAN NOT NULL
);

CREATE SEQUENCE public.agent_memory_versions MINVALUE 0 START 0;

CREATE TABLE public.agent_memory_metadata (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    versions_initialized BOOLEAN NOT NULL
);

INSERT INTO public.agent_memory_metadata (id, versions_initialized)
VALUES (TRUE, TRUE) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.agent_memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_memory_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_memory_metadata ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.agent_memory FROM PUBLIC, authenticated, anonymous;
REVOKE ALL ON public.agent_memory_operations FROM PUBLIC, authenticated, anonymous;
REVOKE ALL ON public.agent_memory_metadata FROM PUBLIC, authenticated, anonymous;
