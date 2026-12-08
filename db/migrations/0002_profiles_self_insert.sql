-- Profiles are self-healing: allow `authenticated` to INSERT their own row.
--
-- The Supabase-era trigger (ON auth.users) has no Neon equivalent — Neon's
-- Managed Auth owns `neon_auth.user`, so triggers cannot attach there. The
-- profile row is instead created lazily: the backend's `store.ensure_profile`
-- upserts at JWT-verification time (owner connection), and this policy lets
-- the Data API path do the same for the row's owner — WITH CHECK pins it to
-- the caller's own id. The seeded test user relies on it too.
CREATE POLICY "profiles_insert_own" ON public.profiles
    FOR INSERT TO authenticated
    WITH CHECK ((SELECT auth.uid() = id));
