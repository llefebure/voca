import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
  restoredSession: { id: 'session-restore', status: 'active' },
  restoredTranscript: [
    {
      speaker: 'assistant',
      text: '',
      payload: {
        kind: 'panel_shown',
        data: {
          panel: {
            id: 'restored-panel',
            title: 'Restored panel',
            markdown: '# Restaurado',
          },
        },
      },
    },
  ],
}))

// `?session=` drives the only restore path; tests opt in per case.
const navigation = vi.hoisted(() => ({ search: '' }))

vi.mock('@/lib/neon', async () => {
  const { createNeonMock } = await import('./helpers/neon-mock')
  return {
    neon: createNeonMock({
      tables: {
        profiles: { maybeSingle: () => seed.profile },
        user_languages: { select: () => seed.languages },
        sessions: { maybeSingle: () => seed.restoredSession },
        transcripts: { select: () => seed.restoredTranscript },
      },
    }),
  }
})

vi.mock('next/navigation', async () => {
  const { createNavigationMock } = await import('./helpers/test-navigation')
  return {
    ...createNavigationMock('/'),
    useSearchParams: () => new URLSearchParams(navigation.search),
  }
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
  // Stable identities across renders, like the real useChat callbacks —
  // restore effects depend on setMessages.
  const setMessages = (next: ChatMessage[] | ((rows: ChatMessage[]) => ChatMessage[])) => {
    snapshot = {
      ...snapshot,
      messages: typeof next === 'function' ? next(snapshot.messages) : next,
    }
    emit()
  }
  const sendMessage = vi.fn(async () => {})
  const stop = vi.fn()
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
        sendMessage,
        setMessages,
        stop,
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
  navigation.search = ''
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

describe('panel layout contracts', () => {
  const shownPart = (id: string, title: string, markdown: string) => ({
    type: 'data-panel_shown',
    id: `panel_shown-${id}`,
    data: { panel: { id, title, markdown } },
  })

  it('mounts the first shown panel expanded in the constrained split', async () => {
    const chat = await chatMock()
    chat.__resetChat({
      status: 'ready',
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            { type: 'text', text: 'Here is the menu.' },
            shownPart('menu', 'Carta del día', '**Tacos**'),
          ],
        },
      ],
    })
    renderChat()

    expect(await screen.findByTestId('panel-pane')).toHaveAttribute('data-collapsed', 'false')
    expect(screen.getByText('Carta del día')).toBeVisible()
    expect(screen.getByText('Tacos')).toBeVisible()
    expect(screen.getByTestId('panel-collapse')).toBeVisible()

    // The sizing/rail contract: the chat flex item can shrink, residual
    // overflow is clipped, and the panel slot is responsive at every width.
    expect(screen.getByTestId('chat-pane')).toHaveClass('min-w-0')
    expect(screen.getByTestId('chat-split')).toHaveClass('overflow-hidden')
    const slot = screen.getByTestId('panel-slot')
    expect(slot).toHaveClass('max-h-[45%]')
    expect(slot).toHaveClass('md:max-h-none')
    expect(slot).toHaveClass('md:w-[clamp(280px,35%,420px)]')
  })

  it('reopens from the rail after a tutor hide; a newer show auto-expands again', async () => {
    const chat = await chatMock()
    chat.__resetChat({
      status: 'ready',
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            shownPart('verbs', 'Verb table', '| hablar | to speak |'),
          ],
        },
      ],
    })
    renderChat()
    expect(await screen.findByTestId('panel-pane')).toHaveAttribute('data-collapsed', 'false')

    // Tutor folds the pane: only the rail remains.
    act(() => {
      chat.__publishChat({
        messages: [
          {
            id: 'a1',
            role: 'assistant',
            parts: [
              shownPart('verbs', 'Verb table', '# Verbos'),
              { type: 'data-panel_hidden', id: 'panel_hidden-verbs', data: { panel_id: 'verbs' } },
            ],
          },
        ],
      })
    })
    expect(screen.getByTestId('panel-pane')).toHaveAttribute('data-collapsed', 'true')
    const rail = screen.getByTestId('panel-rail')
    expect(rail).toBeVisible()

    // Learner reopens from the rail.
    fireEvent.click(rail)
    expect(screen.getByTestId('panel-pane')).toHaveAttribute('data-collapsed', 'false')
    expect(screen.getByRole('heading', { level: 1, name: 'Verbos' })).toBeVisible()

    // A later panel_shown takes over the UI state and auto-expands/focuses.
    act(() => {
      chat.__publishChat({
        messages: [
          {
            id: 'a1',
            role: 'assistant',
            parts: [
              shownPart('verbs', 'Verb table', '# Verbos'),
              { type: 'data-panel_hidden', id: 'panel_hidden-verbs', data: { panel_id: 'verbs' } },
              shownPart('menu', 'Carta del día', '**Tacos**'),
            ],
          },
        ],
      })
    })
    expect(screen.getByTestId('panel-pane')).toHaveAttribute('data-collapsed', 'false')
    expect(screen.getByText('Carta del día')).toBeVisible()
  })

  it('skips legacy panel_shown payloads whose markdown is not a string', async () => {
    const chat = await chatMock()
    chat.__resetChat({
      status: 'ready',
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            { type: 'text', text: 'Legacy payload follows.' },
            {
              type: 'data-panel_shown',
              id: 'panel_shown-legacy',
              data: {
                panel: { id: 'legacy', title: 'Old shape', markdown: { text: 'not a string' } },
              },
            },
          ],
        },
      ],
    })
    renderChat()

    await screen.findByText('Legacy payload follows.')
    expect(screen.queryByTestId('panel-pane')).toBeNull()
    expect(screen.queryByTestId('panel-slot')).toBeNull()
  })

  it('restores a stored panel_shown transcript payload into the same expanded pane', async () => {
    navigation.search = 'session=session-restore'
    renderChat()

    expect(await screen.findByTestId('panel-pane')).toHaveAttribute('data-collapsed', 'false')
    expect(screen.getByText('Restored panel')).toBeVisible()
    expect(screen.getByRole('heading', { level: 1, name: 'Restaurado' })).toBeVisible()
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
