import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseMockOptions } from './helpers/supabase-mock'

/**
 * The first-run onboarding contracts:
 * - the chat gate routes ANY pending profile (no language, or language picked
 *   without the conclusion stamp) to /onboarding — '/' never starts the
 *   guided conversation itself;
 * - the picker writes the pointer through /onboarding/start with the chosen
 *   language, then opens the guided conversation in its own modal right here;
 * - a picked-but-unconcluded visitor to /onboarding rejoins the open modal
 *   (idempotent bodyless rejoin);
 * - the conversation's conclusion (`onboarding_complete`) keeps the farewell
 *   on screen behind an explicit "Start chatting" button with the composer
 *   locked — the click-through into the app is covered by e2e specs.
 *
 * The write itself is a backend endpoint (fetch) — stubbed per test.
 */

// Read lazily by the supabase mock (functions in TableConfig resolve at query
// time) — same hoisted-ref pattern as language-context.test.
const seed = vi.hoisted(() => {
  const seedRef = {
    profile: {
      id: 'test-user',
      target_language: null as string | null,
      onboarded_at: null as string | null,
    },
    onboardingStartResponse: {
      ok: true,
      status: 200,
      body: { session_id: 'sess-onb', kind: 'onboarding', language: 'es' } as unknown,
    },
    tables: undefined as unknown as SupabaseMockOptions['tables'],
  }
  seedRef.tables = {
    profiles: {
      maybeSingle: () => seedRef.profile,
    },
    transcripts: {
      // The modal chat's restore reads the transcript; empty is fine.
      select: () => [],
    },
  }
  return seedRef
})

// The picker/modal only read {ok, status, json()} off the response.
type ResponseLike = { ok: boolean; status: number; json: () => Promise<unknown> }

const fetchMock = vi.hoisted(() =>
  vi.fn(
    async (input?: RequestInfo | URL, init?: RequestInit): Promise<ResponseLike> => {
      void input
      void init
      return {
        ok: seed.onboardingStartResponse.ok,
        status: seed.onboardingStartResponse.status,
        json: async () => seed.onboardingStartResponse.body,
      }
    },
  ),
)

vi.mock('@/lib/supabase', async () => {
  const { createSupabaseMock } = await import('./helpers/supabase-mock')
  return {
    supabase: createSupabaseMock({ tables: seed.tables as never }),
  }
})

vi.mock('next/navigation', async () => {
  const { createNavigationMock } = await import('./helpers/test-navigation')
  return createNavigationMock('/')
})

// The chat views are inert without a real transport; stub the hooks with a
// stateful messages list so modal tests can inject a concluded onboarding.
// Tests reach `__setChatMessages` through a cast (it exists only in the mock).
vi.mock('@ai-sdk/react', () => {
  let messages: unknown[] = []
  return {
    __setChatMessages: (rows: unknown[]) => {
      messages = rows
    },
    useChat: () => ({
      messages,
      sendMessage: vi.fn(async () => {}),
      status: 'ready',
      setMessages: vi.fn((next: unknown) => {
        messages = typeof next === 'function' ? next(messages) : next
      }),
      stop: vi.fn(),
      error: null,
    }),
  }
})
vi.mock('@/lib/use-speech', () => ({
  useSpeech: () => ({
    muted: true,
    toggleMuted: vi.fn(),
    speakingId: null,
    speak: vi.fn(async () => {}),
    stop: vi.fn(),
  }),
}))

import AuthPage from '@/app/auth/page'
import OnboardingPage from '@/app/onboarding/page'
import ChatPage from '@/app/page'
import { LanguageProvider } from '@/components/language-context'
import { navigationState } from './helpers/test-navigation'

// Toasts are incidental to these redirect contracts.
vi.mock('@/components/ui/toast', () => ({ toast: vi.fn() }))

beforeEach(() => {
  cleanup()
  navigationState.pushes.length = 0
  navigationState.replaces.length = 0
  fetchMock.mockClear()
  seed.profile = { id: 'test-user', target_language: null, onboarded_at: null }
  seed.onboardingStartResponse = {
    ok: true,
    status: 200,
    body: { session_id: 'sess-onb', kind: 'onboarding', language: 'es' },
  }
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  // Reset the module-closed chat message list between tests.
  const chat = (await import('@ai-sdk/react')) as unknown as {
    __setChatMessages: (rows: unknown[]) => void
  }
  chat.__setChatMessages([])
})

describe('first-run gate (the chat page)', () => {
  it('routes a never-picked profile to the language picker', async () => {
    render(
      <LanguageProvider>
        <ChatPage />
      </LanguageProvider>,
    )
    await waitFor(() => expect(navigationState.replaces).toContain('/onboarding'))
  })

  it('routes a picked-but-unfinished learner to /onboarding (the modal owns the conversation)', async () => {
    seed.profile = { id: 'test-user', target_language: 'es', onboarded_at: null }
    render(
      <LanguageProvider>
        <ChatPage />
      </LanguageProvider>,
    )
    await waitFor(() => expect(navigationState.replaces).toContain('/onboarding'))
    // '/' starts no session and calls no onboarding endpoint.
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('renders the normal chat once onboarding has concluded', async () => {
    seed.profile = { id: 'test-user', target_language: 'es', onboarded_at: '2026-03-01T10:00:00Z' }
    render(
      <LanguageProvider>
        <ChatPage />
      </LanguageProvider>,
    )
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(navigationState.replaces).toEqual([])
    expect(navigationState.pushes).toEqual([])
  })
})

describe('language pick (/onboarding)', () => {
  beforeEach(() => {
    navigationState.replaces.length = 0
  })

  function renderPicker() {
    return render(<OnboardingPage />)
  }

  it('requires picking a language before Continue enables', async () => {
    renderPicker()
    const spanish = screen.getByRole('button', { name: 'Spanish' })
    expect(spanish).toBeVisible()
    const continueButton = screen.getByRole('button', { name: /continue/i })
    expect(continueButton).toBeDisabled()

    fireEvent.click(spanish)
    expect(continueButton).toBeEnabled()
    expect(fetchMock).not.toHaveBeenCalled() // pick is client-side only
  })

  it('starts the guided conversation for the picked language, in the modal', async () => {
    renderPicker()
    fireEvent.click(screen.getByRole('button', { name: 'Spanish' }))
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/onboarding/start'),
        expect.objectContaining({ method: 'POST' }),
      )
    })
    const [, init] = fetchMock.mock.calls[0]
    expect(JSON.parse(String(init?.body))).toEqual({ language: 'es' })
    // No navigation: the guided conversation opens in this page's modal.
    expect(navigationState.replaces).toEqual([])
    await waitFor(() =>
      expect(screen.getByText('A quick chat to get to know you')).toBeVisible(),
    )
  })

  it("reuses the backend's open conversation id when one exists", async () => {
    seed.onboardingStartResponse = {
      ok: true,
      status: 200,
      body: { session_id: 'sess-9', kind: 'onboarding', language: 'es' },
    }
    renderPicker()
    fireEvent.click(screen.getByRole('button', { name: 'Spanish' }))
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    await waitFor(() =>
      expect(screen.getByText('A quick chat to get to know you')).toBeVisible(),
    )
    expect(navigationState.replaces).toEqual([])
  })

  it('rejoins a picked-but-unconcluded visitor in the modal without a body', async () => {
    seed.profile = { id: 'test-user', target_language: 'es', onboarded_at: null }
    renderPicker()
    await waitFor(() =>
      expect(screen.getByText('A quick chat to get to know you')).toBeVisible(),
    )
    // The rejoin re-request carries no JSON body (idempotent, language known).
    const [, init] = fetchMock.mock.calls[0]
    expect(init?.body).toBeUndefined()
    expect(navigationState.replaces).toEqual([])
  })

  it('keeps the farewell on screen behind "Start chatting" and locks the composer', async () => {
    seed.profile = { id: 'test-user', target_language: 'es', onboarded_at: null }
    // Inject the concluded thread BEFORE the render: the useChat stub holds a
    // module-closed list, and its setMessages stub cannot trigger re-renders.
    const chat = (await import('@ai-sdk/react')) as unknown as {
      __setChatMessages: (rows: unknown[]) => void
    }
    chat.__setChatMessages([
      { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'I love cooking.' }] },
      {
        id: 'm2',
        role: 'assistant',
        parts: [
          { type: 'data-onboarding_complete', data: {} },
          { type: 'text', text: 'Wonderful — your tutor takes it from here!' },
        ],
      },
    ])
    renderPicker()
    await waitFor(() =>
      expect(screen.getByText('A quick chat to get to know you')).toBeVisible(),
    )

    // The farewell stays visible (no abrupt auto-clear)...
    await waitFor(() =>
      expect(screen.getByText('Wonderful — your tutor takes it from here!')).toBeVisible(),
    )
    // ...behind an explicit handoff button that replaces the composer.
    expect(screen.getByRole('button', { name: /start chatting/i })).toBeEnabled()
    // And nothing can send while the conclusion is on screen.
    expect(screen.queryByRole('textbox', { name: /message/i })).toBeNull()
    // The click-through into the regular chat is covered by e2e specs: for
    // the modal subtree jsdom reports contradictory DOM connectivity (the
    // node is in the container's own HTML yet reads as detached), so React
    // event delegation cannot be simulated here — only a real browser is
    // honest about the click.
  })

  it('bails out to / when the backend reports onboarding already completed', async () => {
    seed.onboardingStartResponse = { ok: false, status: 409, body: {} }
    renderPicker()
    fireEvent.click(screen.getByRole('button', { name: 'Spanish' }))
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    await waitFor(() => expect(navigationState.replaces).toEqual(['/']))
  })

  it('sends already-concluded users home', async () => {
    seed.profile = { id: 'test-user', target_language: 'es', onboarded_at: '2026-03-01T10:00:00Z' }
    renderPicker()
    await waitFor(() => expect(navigationState.replaces).toEqual(['/']))
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('auth entry routing', () => {
  beforeEach(() => {
    navigationState.pushes.length = 0
    navigationState.replaces.length = 0
  })

  function renderAuth() {
    // No LanguageProvider: the auth page lives outside it (not app-shell UI).
    return render(<AuthPage />)
  }

  it('sign-up routes straight to the language picker (no / detour)', async () => {
    renderAuth()
    fireEvent.click(screen.getByText('Sign up')) // the mode toggle
    fireEvent.submit(screen.getByRole('button', { name: 'Sign Up' }).closest('form')!)
    await waitFor(() => expect(navigationState.pushes).toContain('/onboarding'))
    expect(navigationState.pushes).not.toContain('/')
  })

  it('sign-in lands on / (the gate directs pending onboardings)', async () => {
    renderAuth()
    fireEvent.submit(screen.getByRole('button', { name: 'Sign In' }).closest('form')!)
    await waitFor(() => expect(navigationState.pushes).toContain('/'))
  })
})
