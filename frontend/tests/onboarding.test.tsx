import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseMockOptions } from './helpers/supabase-mock'

/**
 * The first-run onboarding contracts:
 * - the chat gate routes a NULL-pointer profile to /onboarding, and a picked
 *   but unstamped profile into its guided conversation via /onboarding/start
 *   + the ?session= continue path;
 * - the picker writes the pointer through /onboarding/start with the chosen
 *   language and lands on `/?session=<id>`, reusing an open conversation.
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
      body: { session_id: 'sess-onb', kind: 'onboarding' } as unknown,
    },
    tables: undefined as unknown as SupabaseMockOptions['tables'],
  }
  seedRef.tables = {
    profiles: {
      maybeSingle: () => seedRef.profile,
    },
  }
  return seedRef
})

// The picker/gate only read {ok, status, json()} off the response.
type ResponseLike = { ok: boolean; status: number; json: () => Promise<unknown> }

const fetchMock = vi.hoisted(() =>
  vi.fn(
    async (_input?: RequestInfo | URL, _init?: RequestInit): Promise<ResponseLike> => ({
      ok: seed.onboardingStartResponse.ok,
      status: seed.onboardingStartResponse.status,
      json: async () => seed.onboardingStartResponse.body,
    }),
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

// The chat view is inert without a real transport; stub its hooks with a
// stateful messages list so handoff tests can inject a concluded onboarding.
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

import ChatPage from '@/app/page'
import AuthPage from '@/app/auth/page'
import OnboardingPage from '@/app/onboarding/page'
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
    body: { session_id: 'sess-onb', kind: 'onboarding' },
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

  it('funnels a picked-but-unfinished learner into the guided conversation', async () => {
    seed.profile = { id: 'test-user', target_language: 'es', onboarded_at: null }
    render(
      <LanguageProvider>
        <ChatPage />
      </LanguageProvider>,
    )
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/onboarding/start'),
        expect.objectContaining({ method: 'POST' }),
      )
      expect(navigationState.replaces).toContain('/?session=sess-onb')
    })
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

  it('keeps the farewell on screen until the learner clicks through to the tutor', async () => {
    seed.profile = { id: 'test-user', target_language: 'es', onboarded_at: '2026-03-01T10:00:00Z' }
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
    render(
      <LanguageProvider>
        <ChatPage />
      </LanguageProvider>,
    )

    // The farewell stays visible (no abrupt auto-clear)...
    // (waitFor over the whole assertion: the markdown render swaps the <p>
    // element asynchronously, so findOne-then-assert can race the swap.)
    await waitFor(() =>
      expect(screen.getByText('Wonderful — your tutor takes it from here!')).toBeVisible(),
    )
    // ...behind an explicit handoff button.
    expect(screen.getByRole('button', { name: /meet your tutor/i })).toBeEnabled()
    // And the composer is locked while the conclusion is on screen.
    expect(screen.getByRole('textbox', { name: /message/i })).toBeDisabled()
    // The click-through itself is covered by e2e/onboarding-handoff.spec.mjs:
    // for this subtree jsdom reports contradictory DOM connectivity (the node
    // is in the container's own HTML yet reads as detached), so React event
    // delegation cannot be simulated here — only a real browser is honest
    // about the click.
  })
})

describe('language pick (/onboarding)', () => {
  beforeEach(() => {
    navigationState.replaces.length = 0
  })

  function renderPicker() {
    return render(
      <LanguageProvider>
        <OnboardingPage />
      </LanguageProvider>,
    )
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

  it('starts the guided conversation for the picked language', async () => {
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
    expect(navigationState.replaces).toEqual(['/?session=sess-onb'])
  })

  it("reuses the backend's open conversation id when one exists", async () => {
    seed.onboardingStartResponse = {
      ok: true,
      status: 200,
      body: { session_id: 'sess-9', kind: 'onboarding' },
    }
    renderPicker()
    fireEvent.click(screen.getByRole('button', { name: 'Spanish' }))
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    await waitFor(() => expect(navigationState.replaces).toEqual(['/?session=sess-9']))
  })

  it('bails out to / when the backend reports onboarding already completed', async () => {
    seed.onboardingStartResponse = { ok: false, status: 409, body: {} }
    renderPicker()
    fireEvent.click(screen.getByRole('button', { name: 'Spanish' }))
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    await waitFor(() => expect(navigationState.replaces).toEqual(['/']))
  })

  it('sends already-picked users home', async () => {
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
