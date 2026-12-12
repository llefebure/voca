import { expect, test } from '@playwright/test'

/**
 * Deterministic regression for the chat/panel sizing failures from issue #43:
 *
 * - a wide, non-wrapping chat block must not push the fixed panel offscreen
 *   (chat flex item needs min-w-0; the split clips residual overflow);
 * - below md the stacked panel must stay bounded so the chat keeps a usable
 *   height (long panel markdown scrolls inside the panel, not the page);
 * - the collapsed rail must be a discoverable, accessible reopen control.
 *
 * The stream is the same AI-SDK UI-message protocol the /api/chat proxy emits,
 * with a synthetic data-panel_shown, so this needs no live LLM/backend.
 */

const LONG_UNBROKEN = 'abcdefghijklmnopqrstuvwxyz'.repeat(80)
const CHAT_TEXT = `Here is a wide artifact.\n\n\`\`\`\n${LONG_UNBROKEN}\n\`\`\``
const PANEL_MARKDOWN = [
  '# Carta larga',
  ...Array.from(
    { length: 60 },
    (_, index) =>
      `Línea ${index + 1}: una frase de práctica con suficiente texto para ocupar varias líneas en el panel.`,
  ),
].join('\n\n')

const STREAM = [
  `data: ${JSON.stringify({ type: 'start', messageId: 'chat-panel-1' })}`,
  `data: ${JSON.stringify({ type: 'start-step' })}`,
  `data: ${JSON.stringify({ type: 'text-start', id: 'text' })}`,
  `data: ${JSON.stringify({ type: 'text-delta', id: 'text', delta: CHAT_TEXT })}`,
  `data: ${JSON.stringify({
    type: 'data-panel_shown',
    id: 'panel_shown-1',
    data: {
      panel: { id: 'panel-1', title: 'Carta larga', markdown: PANEL_MARKDOWN },
    },
  })}`,
  `data: ${JSON.stringify({ type: 'text-end', id: 'text' })}`,
  `data: ${JSON.stringify({ type: 'finish-step' })}`,
  `data: ${JSON.stringify({ type: 'finish' })}`,
  'data: [DONE]',
  '',
].join('\n\n')

function expectInside(box, outer, label) {
  expect(box, `${label} should have a layout box`).not.toBeNull()
  expect(box.x, `${label} left edge`).toBeGreaterThanOrEqual(outer.x - 1)
  expect(box.y, `${label} top edge`).toBeGreaterThanOrEqual(outer.y - 1)
  expect(box.x + box.width, `${label} right edge`).toBeLessThanOrEqual(
    outer.x + outer.width + 1,
  )
  expect(box.y + box.height, `${label} bottom edge`).toBeLessThanOrEqual(
    outer.y + outer.height + 1,
  )
}

async function openSyntheticChat(page) {
  await page.route('**/api/backend/sessions/start', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ session_id: 'e2e-chat-panel', greeting: null }),
    }),
  )
  await page.route('**/api/chat', (route) =>
    route.fulfill({ status: 200, contentType: 'text/event-stream', body: STREAM }),
  )

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Chat', exact: true })).toBeVisible({
    timeout: 15_000,
  })
  // The synthetic reply's auto-speak is irrelevant to this layout check.
  await page.evaluate(() => localStorage.setItem('voca-tts-muted', '1'))

  const composer = page.getByRole('textbox', { name: 'Message' })
  await composer.fill('Show me a wide panel')
  await composer.press('Enter')
  await expect(page.getByTestId('panel-pane')).toHaveAttribute('data-collapsed', 'false', {
    timeout: 15_000,
  })
  await expect(page.getByRole('heading', { level: 1, name: 'Carta larga' })).toBeVisible()
  await expect(page.getByText('Here is a wide artifact.')).toBeVisible()
}

async function expectNoDocumentHorizontalOverflow(page) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  expect(metrics.scrollWidth, 'document must not scroll horizontally').toBeLessThanOrEqual(
    metrics.innerWidth,
  )
}

test('chat and panel stay on-screen and usable at desktop and stacked widths', async ({
  page,
}) => {
  // Desktop: the panel is a fixed-width sibling; wide chat content must not
  // push it past the split's right edge.
  await page.setViewportSize({ width: 1440, height: 900 })
  await openSyntheticChat(page)

  const splitBox = await page.getByTestId('chat-split').boundingBox()
  const chatBox = await page.getByTestId('chat-pane').boundingBox()
  const panelBox = await page.getByTestId('panel-slot').boundingBox()
  const viewport = { x: 0, y: 0, width: 1440, height: 900 }
  expectInside(splitBox, viewport, 'split')
  expectInside(chatBox, viewport, 'chat pane')
  expectInside(panelBox, viewport, 'panel')
  expect(chatBox.width, 'chat stays usable beside the panel').toBeGreaterThan(300)
  expect(panelBox.width).toBeGreaterThanOrEqual(280)
  expect(panelBox.width).toBeLessThanOrEqual(420)
  await expectNoDocumentHorizontalOverflow(page)

  // Stacked below md: long panel markdown gets a bounded, internally
  // scrollable region instead of squeezing the chat to zero height.
  await page.setViewportSize({ width: 700, height: 900 })
  await expect.poll(async () => (await page.getByTestId('panel-slot').boundingBox())?.height).toBeGreaterThan(0)

  const stackedSplit = await page.getByTestId('chat-split').boundingBox()
  const stackedChat = await page.getByTestId('chat-pane').boundingBox()
  const stackedPanel = await page.getByTestId('panel-slot').boundingBox()
  expectInside(stackedChat, { x: 0, y: 0, width: 700, height: 900 }, 'stacked chat')
  expectInside(stackedPanel, { x: 0, y: 0, width: 700, height: 900 }, 'stacked panel')
  expect(stackedChat.height, 'chat keeps a usable height').toBeGreaterThan(100)
  expect(stackedPanel.height, 'panel is bounded to 45% of the split').toBeLessThanOrEqual(
    stackedSplit.height * 0.45 + 2,
  )

  const panelScroll = await page
    .locator('[data-testid="panel-pane"] .overflow-y-auto')
    .evaluate((element) => ({ scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }))
  expect(panelScroll.scrollHeight, 'panel content scrolls internally').toBeGreaterThan(
    panelScroll.clientHeight,
  )
  await expectNoDocumentHorizontalOverflow(page)

  // Fold to the horizontal mobile rail, then reopen from it.
  await page.getByTestId('panel-collapse').click()
  const rail = page.getByTestId('panel-rail')
  await expect(rail).toBeVisible()
  await expect(rail).toHaveAccessibleName('Reopen panel')
  await expect(page.getByTestId('panel-pane')).toHaveAttribute('data-collapsed', 'true')
  const railBox = await page.getByTestId('panel-slot').boundingBox()
  expect(railBox.height, 'mobile rail stays a 48px bar').toBeLessThanOrEqual(50)
  await rail.click()
  await expect(page.getByTestId('panel-pane')).toHaveAttribute('data-collapsed', 'false')
  await expect(page.getByRole('heading', { level: 1, name: 'Carta larga' })).toBeVisible()
})
