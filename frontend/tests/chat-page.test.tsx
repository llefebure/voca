import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Chat-page regression harness for issue #37:
 *
 * - finishing a tutor turn must preserve the existing chat DOM (the AI SDK
 *   publishes cloned message snapshots; the renderer must be insensitive to
 *   that array churn, not mutate/mirror it);
 * - the first panel event must not move/remount an already visible thread;
 * - the tutor action row must not depend on pointer/focus location.
 *
 * The `@ai-sdk/react` mock is a module-level external store: tests publish
 * snapshots into the mounted page with `useSyncExternalStore`, which is the
 * same "rerender from the library" contract the real hook has. The rendering
 * under test is the real ChatPage (real MessageScroller, markdown, panels).
 */

const seed = vi.hoisted(() => ({
  profile: {
    id: 'test-user',
    target_language: 'es',
    onboarded_at: '2026-03-01T10:00:00Z',
  },
  languages: [
    { language: 'es', last_practiced_at: '2026-03-05T10:00:00Z', onboarded_at: '2026-03-01T10:00:00Z' },
  ],
}))

vi.mock('@/lib/neon', async () => {
  const { createNeonMock } = await import('./helpers/neon-mock')
  return {
    neon: createNeonMock({
      tables: {
        profiles: { maybeSingle: () => seed.profile },
        user_languages: { select: () => seed.languages },
      },
    }),
  }
})

vi.mock('next/navigation', async () => {
  const { createNavigationMock } = await import('./helpers/test-navigation')
  return createNavigationMock('/')
})

// Speech is irrelevant to these render contracts; keep the engine out of jsdom.
vi.mock('@/lib/use-speech', () => ({
  useSpeech: () => ({
    muted: true,
    toggleMuted: vi.fn(),
    speakingId: null,
    speak: vi.fn(async () => {}),
    stop: vi.fn(),
  }),
}))

vi.mock('@/components/ui/toast', () => ({ toast: vi.fn() }))

type ChatMessage = {
  id: string
  role: 'user' | 'assistant' | 'system'
  parts: Array<Record<string, unknown>>
}
type ChatSnapshot = { messages: ChatMessage[]; status: string }
type ChatMock = {
  __resetChat: (next?: Partial<ChatSnapshot>) => void
  __publishChat: (next: Partial<ChatSnapshot>) => void
}

vi.mock('@ai-sdk/react', async () => {
  const React = await import('react')
  let snapshot: ChatSnapshot = { messages: [], status: 'ready' }
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const emit = () => {
    for (const listener of [...listeners]) listener()
  }
  return {
    __resetChat: (next?: Partial<ChatSnapshot>) => {
      snapshot = { messages: [], status: 'ready', ...next }
    },
    __publishChat: (next: Partial<ChatSnapshot>) => {
      snapshot = { ...snapshot, ...next }
      emit()
    },
    useChat: () => {
      const current = React.useSyncExternalStore(
        subscribe,
        () => snapshot,
        () => snapshot,
      )
      return {
        messages: current.messages,
        status: current.status,
        sendMessage: vi.fn(async () => {}),
        setMessages: vi.fn(
          (next: ChatMessage[] | ((rows: ChatMessage[]) => ChatMessage[])) => {
            snapshot = {
              ...snapshot,
              messages: typeof next === 'function' ? next(snapshot.messages) : next,
            }
            emit()
          },
        ),
        stop: vi.fn(),
        error: null,
      }
    },
  }
})

import ChatPage from '@/app/page'
import { LanguageProvider } from '@/components/language-context'

async function chatMock(): Promise<ChatMock> {
  return (await import('@ai-sdk/react')) as unknown as ChatMock
}

function bubbleFor(text: string): HTMLElement {
  const node = screen.getByText(text).closest('[data-slot="bubble-content"]')
  if (!(node instanceof HTMLElement)) {
    throw new Error(`No bubble-content ancestor for ${JSON.stringify(text)}`)
  }
  return node
}

function renderChat() {
  return render(
    <LanguageProvider>
      <ChatPage />
    </LanguageProvider>,
  )
}

beforeEach(async () => {
  cleanup()
  const chat = await chatMock()
  chat.__resetChat()
})

afterEach(() => {
  cleanup()
})

describe('chat thread stability', () => {
  it('preserves existing message DOM when the assistant stream reaches ready', async () => {
    const chat = await chatMock()
    chat.__resetChat({
      status: 'streaming',
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Hola' }] },
        {
          id: 'a1',
          role: 'assistant',
          parts: [{ type: 'text', text: '¡Hola! ¿Qué' }],
        },
      ],
    })
    renderChat()

    await screen.findByText('Hola')
    const userBubble = bubbleFor('Hola')
    const assistantBubble = bubbleFor('¡Hola! ¿Qué')

    // The AI SDK publishes a fresh snapshot array and the terminal status.
    act(() => {
      chat.__publishChat({
        status: 'ready',
        messages: [
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Hola' }] },
          {
            id: 'a1',
            role: 'assistant',
            parts: [{ type: 'text', text: '¡Hola! ¿Qué tal?' }],
          },
        ],
      })
    })

    expect(screen.getByText('¡Hola! ¿Qué tal?')).toBeVisible()
    expect(bubbleFor('Hola')).toBe(userBubble)
    expect(bubbleFor('¡Hola! ¿Qué tal?')).toBe(assistantBubble)
  })

  it('keeps the chat thread mounted when the first panel opens', async () => {
    const chat = await chatMock()
    chat.__resetChat({
      status: 'ready',
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Show me a verb table' }] },
        {
          id: 'a1',
          role: 'assistant',
          parts: [{ type: 'text', text: 'Here is a panel for you.' }],
        },
      ],
    })
    renderChat()

    await screen.findByText('Show me a verb table')
    const userBubble = bubbleFor('Show me a verb table')
    const assistantBubble = bubbleFor('Here is a panel for you.')

    act(() => {
      chat.__publishChat({
        messages: [
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Show me a verb table' }] },
          {
            id: 'a1',
            role: 'assistant',
            parts: [
              { type: 'text', text: 'Here is a panel for you.' },
              {
                type: 'data-panel_shown',
                id: 'panel_shown-verbs',
                data: {
                  panel: { id: 'verbs', title: 'Verb table', markdown: '| hablar | to speak |' },
                },
              },
            ],
          },
        ],
      })
    })

    expect(screen.getByTestId('panel-pane')).toBeInTheDocument()
    expect(bubbleFor('Show me a verb table')).toBe(userBubble)
    expect(bubbleFor('Here is a panel for you.')).toBe(assistantBubble)
  })

  it('keeps message DOM when earlier positions change', async () => {
    const chat = await chatMock()
    chat.__resetChat({
      status: 'ready',
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'My answer' }] },
        {
          id: 'a1',
          role: 'assistant',
          parts: [{ type: 'text', text: 'Good try' }],
        },
      ],
    })
    renderChat()

    await screen.findByText('My answer')
    const userBubble = bubbleFor('My answer')
    const assistantBubble = bubbleFor('Good try')

    // Greeting prepends a message; a non-text part appears before the text.
    act(() => {
      chat.__publishChat({
        messages: [
          {
            id: 'greet-session-1',
            role: 'assistant',
            parts: [{ type: 'text', text: 'Welcome back!' }],
          },
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'My answer' }] },
          {
            id: 'a1',
            role: 'assistant',
            parts: [
              { type: 'data-status', id: 'status-a1', data: { text: 'Thinking…' } },
              { type: 'text', text: 'Good try' },
            ],
          },
        ],
      })
    })

    expect(screen.getByText('Welcome back!')).toBeVisible()
    expect(bubbleFor('My answer')).toBe(userBubble)
    expect(bubbleFor('Good try')).toBe(assistantBubble)
  })
})

describe('tutor action row visibility', () => {
  it('keeps tutor actions visible when the composer takes pointer and focus', async () => {
    const chat = await chatMock()
    chat.__resetChat({
      status: 'ready',
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          parts: [{ type: 'text', text: 'A steady reply' }],
        },
      ],
    })
    renderChat()

    const message = (await screen.findByText('A steady reply')).closest(
      '[data-slot="message"]',
    )
    const actionButton = message?.querySelector('button')
    if (!(actionButton instanceof HTMLElement)) throw new Error('No translate action')
    const actionRow = actionButton.parentElement
    if (!(actionRow instanceof HTMLElement)) throw new Error('No action row')
    expect(actionRow).toHaveClass('opacity-100')
    expect(actionRow).not.toHaveClass('opacity-40')
    expect(actionRow).not.toHaveClass('group-hover/message:opacity-100')

    // Pointer and focus move to the composer, exactly as while typing.
    const composer = screen.getByRole('textbox', { name: 'Message' })
    act(() => {
      composer.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      composer.focus()
    })

    const sameAction = message?.querySelector('button')
    expect(sameAction).toBe(actionButton)
    expect(actionRow).toBeVisible()
    expect(actionRow).toHaveClass('opacity-100')
  })

  it('sends the verified bearer token with translate requests', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ translation: 'Hello' }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const chat = await chatMock()
      chat.__resetChat({
        status: 'ready',
        messages: [
          {
            id: 'a1',
            role: 'assistant',
            parts: [{ type: 'text', text: 'A steady reply' }],
          },
        ],
      })
      renderChat()

      const message = (await screen.findByText('A steady reply')).closest(
        '[data-slot="message"]',
      )
      const actionButton = message?.querySelector('button')
      if (!(actionButton instanceof HTMLElement)) throw new Error('No translate action')
      await act(async () => {
        actionButton.click()
      })

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
      expect(url).toContain('/api/backend/translate')
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer test-token')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
