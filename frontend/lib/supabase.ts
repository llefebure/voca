import { createClient } from '@neon/neon-js/supabase'

/**
 * The browser's Supabase-compatible Neon client: auth methods
 * (`signInWithPassword`, `getUser`, …) and `from()` queries keep their shapes
 * (Neon's Managed Better Auth + PostgREST-compatible Data API behind it).
 *
 * `NEXT_PUBLIC_NEON_URL` is the base URL `@neon/neon-js` derives both service
 * URLs from: the host and database of the project's connection string over
 * https (worktree_env.py writes it per Neon branch).
 */
const neonUrl = process.env.NEXT_PUBLIC_NEON_URL || ''

export const supabase = createClient(neonUrl)
