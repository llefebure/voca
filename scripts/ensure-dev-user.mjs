#!/usr/bin/env node
/**
 * Ensures the dev test user exists and its login works, so `uv run task dev`
 * always leaves a ready-to-use test sign-in behind. Reuses the E2E seeder
 * (frontend/e2e/helpers/seed-user.mjs) so dev startup and the browser tests
 * share exactly one identity.
 *
 * Env comes from the task's dotenv (src/voca/.env), same mechanism as
 * `test:e2e`: NEON_URL (the Neon auth/Data-API base URL), which resolves per
 * Neon branch via worktree_env.py sync.
 */
import { TEST_EMAIL, TEST_PASSWORD, ensureUser } from '../frontend/e2e/helpers/seed-user.mjs'

try {
  await ensureUser()
  console.log(`Dev test user ready — sign in at /auth as ${TEST_EMAIL} / ${TEST_PASSWORD}`)
} catch (err) {
  console.error(`Could not ensure the dev test user login: ${err?.message ?? err}`)
  console.error(
    'Is the Neon project linked (`neon login`, .neon present) and is src/voca/.env complete (`uv run task env:sync`)?',
  )
  process.exit(1)
}
