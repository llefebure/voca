/**
 * Seeds the dev/E2E test user into the linked Neon branch: creates the auth
 * user through Managed Better Auth (or re-signs-in when it already exists),
 * then stamps the onboarding state (`profiles.onboarded_at` + `target_language`,
 * `user_languages.onboarded_at`/`last_practiced_at`) through the Data API as
 * that very user — the same writes the RLS policies allow the browser, so no
 * service key is needed. Used by the E2E setup (auth.setup.mjs) and by
 * `uv run task dev` via scripts/ensure-dev-user.mjs.
 *
 * Env comes from the task's dotenv (src/voca/.env): NEON_URL (the
 * `@neon/neon-js/supabase` base URL, worktree_env.py-written per branch).
 *
 * Profile rows exist before this runs: the schema's on_auth_user_created
 * trigger inserts one when Better Auth creates the user, so this script only
 * updates the pointer + stamps.
 */

const TEST_EMAIL = process.env.SEED_EMAIL ?? 'test@test.com'
const TEST_PASSWORD = process.env.SEED_PASSWORD ?? 'testtest'
const TEST_LANGUAGE = process.env.SEED_LANGUAGE ?? 'es'

async function loadConfig() {
  const neonUrl = process.env.NEON_URL
  if (!neonUrl) {
    throw new Error(
      'Seeding has no NEON_URL. Run via `uv run task ensure-dev-user` / `dev` ' +
        '(the task exports src/voca/.env; run `uv run task env:sync` first).',
    )
  }
  const { createClient } = await import('@neon/neon-js/supabase')
  return createClient(neonUrl)
}

export async function ensureUser() {
  const client = await loadConfig()

  // Create the user; an existing account resolves through sign-in below.
  const { error: signUpError } = await client.auth.signUp({
    email: TEST_EMAIL,
    password: TEST_PASSWORD,
  })
  if (signUpError) {
    // Re-assert the known password works — even when the account pre-existed
    // with different credentials (e.g. a re-seed of a branch).
    const { error: signInError } = await client.auth.signInWithPassword({
      email: TEST_EMAIL,
      password: TEST_PASSWORD,
    })
    if (signInError) {
      throw new Error(`Could not seed the test user: ${signUpError.message}`)
    }
  }

  const {
    data: { session },
    error: sessionError,
  } = await client.auth.getSession()
  if (sessionError || !session?.user?.id) {
    throw new Error(`No session for the seeded user: ${sessionError?.message ?? 'none'}`)
  }

  // Stamp onboarded state as the user itself: profiles row (created by the
  // on_auth_user_created trigger) gets the onboarding timestamp + pointer,
  // and the per-language row gets its onboarding + practice stamps.
  const now = new Date().toISOString()
  const profile = await client
    .from('profiles')
    .update({ onboarded_at: now, target_language: TEST_LANGUAGE })
    .eq('id', session.user.id)
  if (profile.error) {
    throw new Error(`Could not stamp the seeded user's profile: ${profile.error.message}`)
  }

  const languageRow = await client.from('user_languages').upsert(
    {
      user_id: session.user.id,
      language: TEST_LANGUAGE,
      onboarded_at: now,
      last_practiced_at: now,
    },
    { onConflict: 'user_id,language' },
  )
  if (languageRow.error) {
    throw new Error(`Could not upsert the seeded user_languages row: ${languageRow.error.message}`)
  }

  return session.user.id
}

export { TEST_EMAIL, TEST_PASSWORD }
