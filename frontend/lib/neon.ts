import { createClient } from '@neon/neon-js'

/**
 * The browser's native Neon client: Better Auth's `auth` API plus the
 * PostgREST-compatible Data API through `from()`.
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

// Keep the return type on the vanilla adapter. The package's React entry has
// the same function name; resolving the one-string overload explicitly keeps
// `useSession` a subscribable atom rather than a React hook.
function buildNativeClient(url: string) {
  return createClient(url)
}

type NeonClient = ReturnType<typeof buildNativeClient>

function buildNeonClient(): NeonClient {
  const neonUrl = process.env.NEXT_PUBLIC_NEON_URL
  if (!neonUrl) {
    const missing = () => {
      throw new Error(
        'NEXT_PUBLIC_NEON_URL is not set — the Neon client needs it (from .env.local / the deploy environment); the data/auth client is unusable without it.',
      )
    }
    return new Proxy({} as NeonClient, {
      get: () => missing,
    })
  }
  return buildNativeClient(neonUrl)
}

export const neon: NeonClient = buildNeonClient()
