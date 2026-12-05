import { expect, test } from '@playwright/test'

/**
 * The redesigned first-run onboarding: sign up → language pick → the guided
 * conversation opens in its own modal on /onboarding (its opener is a
 * server-written transcript row — no LLM needed) — never the regular chat.
 *
 * Runs in a fresh browser context (no storage state): the seeded E2E user is
 * already onboarded, so this exercises the real signup path end to end.
 */

test('signup → language pick → the guided onboarding modal', async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()

  try {
    await page.goto('/auth')
    // Switch to signup mode, create a fresh account.
    await page.getByRole('button', { name: 'Sign up', exact: true }).click()
    await page.getByLabel('Email').fill(`e2e-onboarding-${Date.now()}@voca.local`)
    await page.getByLabel('Password').fill('e2e-onboarding-password-1')
    await page.getByRole('button', { name: 'Sign Up', exact: true }).click()

    // The pending gate routes the new user to the picker.
    await expect(page.getByRole('heading', { name: 'Welcome to Voca', exact: true })).toBeVisible({
      timeout: 15_000,
    })

    await page.getByRole('button', { name: 'Spanish', exact: true }).click()
    await expect(page.getByRole('button', { name: /Continue/i })).toBeEnabled()
    await page.getByRole('button', { name: /Continue/i }).click()

    // The guided conversation opens in its own modal, still on /onboarding —
    // with its opener row replayed from the transcript (written server-side
    // at session creation).
    await expect(
      page.getByText('A quick chat to get to know you', { exact: true }),
    ).toBeVisible({ timeout: 15_000 })
    await expect(page).toHaveURL(/\/onboarding$/)
    await expect(page.getByText('Why are you learning Spanish?')).toBeVisible({
      timeout: 15_000,
    })
  } finally {
    await context.close()
  }
})
