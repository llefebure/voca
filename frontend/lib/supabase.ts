import { createClient } from '@neon/neon-js/supabase'

/**
 * The browser's Supabase-compatible Neon client: auth methods
 * (`signInWithPassword`, `getUser`, …) and `from()` queries keep their shapes
 * (Neon's Managed Better Auth + PostgREST-compatible Data API behind it).
 *
 * `NEXT_PUBLIC_NEON_URL` is the base URL `@neon/neon-js` derives both service
 * URLs from: the host and database of the project's connection string over
 * https (worktree_env.py writes it per Neon branch).
 *
 * Every call site runs in the browser (effects), but this module is imported
 * by the whole server graph, and prerendering a page (e.g. /_not-found)
 * happens in builds WITHOUT the gitignored env files. So the construction is
 * gated on the env: absent, the import succeeds and the stub throws the
 * loud, named error on first use (a real deployment never sees this — its
 * build carries the env); present, the client is built with exactly that URL.
 * (neon-js's string form also rejects short hostnames — a build placeholder
 * must carry ≥3 dot-separated labels.)
 */

type NeonSupabaseClient = ReturnType<typeof createClient>

function buildNeonSupabaseClient(): NeonSupabaseClient {
  const neonUrl = process.env.NEXT_PUBLIC_NEON_URL
  if (!neonUrl) {
    const missing = () => {
      throw new Error(
        'NEXT_PUBLIC_NEON_URL is not set — the Neon client needs it (from .env.local / the deploy environment); the data/auth client is unusable without it.',
      )
    }
    return new Proxy({} as NeonSupabaseClient, {
      get: () => missing,
    })
  }
  return createClient(neonUrl)
}

export const supabase: NeonSupabaseClient = buildNeonSupabaseClient()
