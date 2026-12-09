import { expect, test } from '@playwright/test'

/**
 * The onboarding handoff interaction, in the guided conversation's modal: when
 * the onboarding agent concludes (its finish tool streams
 * `onboarding_complete`), the composer swaps for an explicit "Start chatting"
 * button, and only that click moves the learner into the regular chat.
 *
 * Fresh signup (own context) + the /chat round trip intercepted with a
 * synthetic UI-message stream — exactly the frames the /api/chat proxy writes
 * (verified against the live proxy), including the `data-onboarding_complete`
 * part — so this needs no live LLM and stays deterministic.
 */

const FAREWELL = 'That was great — your tutor takes it from here!'

const STREAM = [
  `data: ${JSON.stringify({ type: 'start', messageId: 'probe-1' })}`,
  `data: ${JSON.stringify({ type: 'start-step' })}`,
  `data: ${JSON.stringify({ type: 'text-start', id: 'text' })}`,
  `data: ${JSON.stringify({ type: 'text-delta', id: 'text', delta: FAREWELL })}`,
  `data: ${JSON.stringify({ type: 'data-onboarding_complete', id: 'oc-1', data: {} })}`,
  `data: ${JSON.stringify({ type: 'text-end', id: 'text' })}`,
  `data: ${JSON.stringify({ type: 'finish-step' })}`,
  `data: ${JSON.stringify({ type: 'finish' })}`,
  'data: [DONE]',
  '',
].join('\n\n')

test('onboarding conclusion waits for the learner to click through', async ({ browser }) => {
  // Truly fresh (the project's storage state must not apply): a signed-up
  // fresh user is the contract under test — with the smoke project's
  // signed-in state inherited into newContext(), neon-js keeps the seeded
  // user's session after signUp and the language context never resets.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  const page = await context.newPage()

  try {
    // Fresh signup → picker (same choreography as onboarding.spec.mjs).
    await page.goto('/auth')
    await page.getByRole('button', { name: 'Sign up', exact: true }).click()
    await page.getByLabel('Email').fill(`e2e-handoff-${Date.now()}@voca.local`)
    await page.getByLabel('Password').fill('e2e-handoff-password-1')
    await page.getByRole('button', { name: 'Sign Up', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Welcome to Voca', exact: true })).toBeVisible({
      timeout: 15_000,
    })

    // The /chat round trip resolves with the conclusion, so no LLM is needed.
    await page.route('**/api/chat', (route) =>
      route.fulfill({ status: 200, contentType: 'text/event-stream', body: STREAM }),
    )

    await page.getByRole('button', { name: 'Spanish', exact: true }).click()
    await page.getByRole('button', { name: /Continue/i }).click()

    // The modal conversation opens (opener replayed from the transcript).
    const composer = page.getByRole('textbox', { name: 'Message' })
    await expect(page.getByText('Why are you learning Spanish?')).toBeVisible({
      timeout: 15_000,
    })

    await composer.fill('ok!')
    await composer.press('Enter')

    // The farewell streams in and stays — no abrupt auto-clear...
    await expect(page.getByText(FAREWELL)).toBeVisible({ timeout: 15_000 })
    // ...with the composer swapped out for the explicit handoff button.
    const handoff = page.getByRole('button', { name: /start chatting/i })
    await expect(handoff).toBeEnabled()
    await expect(composer).toBeHidden()

    // Clicking through leaves the modal for the regular chat.
    await handoff.click()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByText('Ready to practice?')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
  } finally {
    await context.close()
  }
})
