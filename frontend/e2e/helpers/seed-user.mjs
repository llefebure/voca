/**
 * Seeds the dev/E2E test user into the linked Neon branch: creates the auth
 * user through Managed Better Auth (or re-signs-in when it already exists),
 * then stamps the onboarding state (`profiles.onboarded_at` +
 * `target_language`, `user_languages.onboarded_at`/`last_practiced_at`)
 * through the Neon Data API as that very user — the exactly-allowed writes
 * the RLS policies grant the browser, so no service key exists or is needed.
 * Used by the E2E setup (auth.setup.mjs) and by `uv run task dev` via
 * scripts/ensure-dev-user.mjs.
 *
 * Env comes from the task's dotenv (src/voca/.env): NEON_AUTH_BASE_URL +
 * NEON_DATA_API_URL (worktree_env.py writes both per Neon branch). Better
 * Auth sessions are cookie-based, so this script keeps a tiny cookie jar and
 * fetches the JWT from the auth service's `/token` endpoint (what the neon-js
 * client's `.token()` method hits) before calling the Data API.
 *
 * Profile rows exist before this runs: nothing on Neon is allowed to attach a
 * trigger to `neon_auth.user`, so the *backend* guarantees the profile row
 * (services/store.ensure_profile at JWT-verification time) — and this script
 * updates it the same way the app's first request would.
 */

const TEST_EMAIL = process.env.SEED_EMAIL ?? 'test@test.com'
const TEST_PASSWORD = process.env.SEED_PASSWORD ?? 'testtest'
const TEST_LANGUAGE = process.env.SEED_LANGUAGE ?? 'es'

const APP_ORIGIN = 'http://localhost:3000' // localhost origins are pre-trusted by Neon Auth

function loadConfig() {
  const authBase = (process.env.NEON_AUTH_BASE_URL ?? '/').replace(/\/$/, '')
  const dataApi = (process.env.NEON_DATA_API_URL ?? '/').replace(/\/$/, '')
  if (!authBase.startsWith('http') || !dataApi.startsWith('http')) {
    throw new Error(
      'Seeding has no NEON_AUTH_BASE_URL / NEON_DATA_API_URL. Run via ' +
        '`uv run task ensure-dev-user` / `dev` (the task exports src/voca/.env; ' +
        'run `uv run task env:sync` first).',
    )
  }
  return { authBase, dataApi }
}

/** Minimal cookie jar: keeps only the auth service's session cookies. */
class CookieJar {
  constructor() {
    this.cookies = new Map()
  }

  absorb(response) {
    for (const setCookie of response.headers.getSetCookie?.() ?? []) {
      const pair = setCookie.split(';')[0]
      const name = pair.slice(0, pair.indexOf('=')).trim()
      if (name) this.cookies.set(name, pair.slice(pair.indexOf('=') + 1).trim())
    }
  }

  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
  }
}

async function authPost(config, jar, path, body) {
  const response = await fetch(`${config.authBase}/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: APP_ORIGIN,
      ...(jar.header() ? { Cookie: jar.header() } : {}),
    },
    body: JSON.stringify(body ?? {}),
  })
  jar.absorb(response)
  return response
}

async function ensureUser() {
  const config = loadConfig()
  const jar = new CookieJar()

  // Create the user; an existing account falls through to sign-in below.
  let response = await authPost(config, jar, 'sign-up/email', {
    name: TEST_EMAIL.split('@')[0],
    email: TEST_EMAIL,
    password: TEST_PASSWORD,
  })
  if (!response.ok) {
    // Re-assert the known password works — even when the account pre-existed
    // with different credentials (e.g. a re-seed of an older branch).
    response = await authPost(config, jar, 'sign-in/email', {
      email: TEST_EMAIL,
      password: TEST_PASSWORD,
    })
    if (!response.ok) {
      throw new Error(`Could not seed the test user: HTTP ${response.status} (${await response.text()})`)
    }
  }

  // The JWT (15-min EdDSA token with the `sub` + `role: authenticated`
  // claims) — what the Data API and the Voca backend verify.
  const tokenResponse = await fetch(`${config.authBase}/token`, {
    headers: { Origin: APP_ORIGIN, Cookie: jar.header() },
  })
  if (!tokenResponse.ok) {
    throw new Error(`Could not fetch the auth JWT: HTTP ${tokenResponse.status}`)
  }
  const token = (await tokenResponse.json()).token
  if (!token) throw new Error('The auth service returned no JWT; cannot stamp onboarding state')

  const apiHeaders = {
    Authorization: `Bearer ${token}`,
    Origin: APP_ORIGIN,
    'Content-Type': 'application/json',
  }

  const now = new Date().toISOString()
  // Stamp onboarded state with the user's own allowed writes (the same calls
  // the onboarding flow makes through the browser client).
  const profile = await fetch(`${config.dataApi}/profiles`, {
    method: 'POST',
    headers: { ...apiHeaders, Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({
      id: userFromJwt(token),
      onboarded_at: now,
      target_language: TEST_LANGUAGE,
    }),
  })
  if (!profile.ok) {
    throw new Error(`Could not stamp the seeded user's profile: HTTP ${profile.status}`)
  }

  const languageRow = await fetch(`${config.dataApi}/user_languages?on_conflict=user_id,language`, {
    method: 'POST',
    headers: { ...apiHeaders, Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({
      user_id: userFromJwt(token),
      language: TEST_LANGUAGE,
      onboarded_at: now,
      last_practiced_at: now,
    }),
  })
  if (!languageRow.ok) {
    throw new Error(`Could not upsert the seeded user_languages row: HTTP ${languageRow.status}`)
  }

  return userFromJwt(token)
}

function userFromJwt(token) {
  const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
  return payload.sub
}

export { TEST_EMAIL, TEST_PASSWORD, ensureUser }
