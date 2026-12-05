import { expect, test } from '@playwright/test'

/**
 * The onboarding handoff interaction: when the onboarding agent concludes
 * (its finish tool streams `onboarding_complete`), the farewell stays on
 * screen behind an explicit "Meet your tutor" button, the composer locks, and
 * the click clears the conversation for the regular tutor.
 *
 * The /chat round trip is intercepted with a synthetic UI-message stream —
 * exactly the frames the /api/chat proxy writes (verified against the live
 * proxy), including the `data-onboarding_complete` part — so this needs no
 * live LLM and stays deterministic.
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

test('onboarding conclusion waits for the learner to click through', async ({ page }) => {
  await page.route('**/api/chat', (route) =>
    route.fulfill({ status: 200, contentType: 'text/event-stream', body: STREAM }),
  )

  const composer = page.getByRole('textbox', { name: 'Message' })
  await page.goto('/')
  await expect(composer).toBeVisible({ timeout: 15_000 })
  await composer.fill('ok!')
  await composer.press('Enter')

  // The farewell streams in and stays — no abrupt auto-clear...
  await expect(page.getByText(FAREWELL)).toBeVisible({ timeout: 15_000 })
  // ...behind the explicit handoff button, with the composer locked.
  const handoff = page.getByRole('button', { name: /meet your tutor/i })
  await expect(handoff).toBeEnabled()
  await expect(composer).toBeDisabled()

  // Clicking through clears the thread and unlocks the regular chat.
  await handoff.click()
  await expect(page.getByText(FAREWELL)).toBeHidden()
  await expect(handoff).toBeHidden()
  await expect(composer).toBeEnabled()
})
