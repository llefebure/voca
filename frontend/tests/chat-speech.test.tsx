import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Page-level auto-play/replay regression for issue #45.
 *
 * This suite uses the REAL ChatPage and the REAL useSpeech hook (only the
 * phonon engine, TTS gate, Neon and AI SDK are mocked), so the auto-play
 * effect, the replay/stop controls, the voice-picker's separate hook
 * instance, and session-ending cancellation are exercised through the same
 * path a learner uses. Audio is a controllable fake.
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
    { speaker: 'user', text: 'Hola', payload: null },
    { speaker: 'assistant', text: '¡Hola! ¿Qué tal?', payload: null },
  ],
}))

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

vi.mock('@/components/ui/toast', () => ({ toast: vi.fn() }))

const ttsMocks = vi.hoisted(() => {
  const instance = {
    voices: [] as string[],
    addVoice: vi.fn(async (name: string) => {
      instance.voices.push(name)
    }),
    synthWav: vi.fn(async () => new Blob(['WAV'])),
  }
  return {
    instance,
    getTts: vi.fn(async () => instance),
    voiceUrl: vi.fn(
      (name: string) =>
        `https://huggingface.co/gradium/phonon-voices/resolve/main/voices/fake-${name}.safetensors`,
    ),
  }
})

vi.mock('@/lib/phonon-tts', () => ({
  getTts: ttsMocks.getTts,
  voiceUrl: ttsMocks.voiceUrl,
}))

vi.mock('@/lib/tts-session', () => ({
  ensureTtsSession: vi.fn(async () => true),
  resetTtsSession: vi.fn(),
}))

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

// Same external-store shape as the real useChat: publish snapshots with
// useSyncExternalStore so the page rerenders like the AI SDK does.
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
import { resetSpeechDebugForTests } from '@/lib/speech-debug'
import { deferred, FakeAudio, installFakeAudio, type FakeAudioHarness } from './helpers/fake-audio'

async function chatMock(): Promise<ChatMock> {
  return (await import('@ai-sdk/react')) as unknown as ChatMock
}

function renderChat() {
  return render(
    <LanguageProvider>
      <ChatPage />
    </LanguageProvider>,
  )
}

function assistantMessage(text = '¡Hola! ¿Qué tal?') {
  return { id: 'a1', role: 'assistant' as const, parts: [{ type: 'text', text }] }
}

let audio: FakeAudioHarness
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(async () => {
  cleanup()
  navigation.search = ''
  audio = installFakeAudio()
  window.localStorage.clear()
  resetSpeechDebugForTests()
  ttsMocks.getTts.mockClear()
  ttsMocks.instance.voices.length = 0
  ttsMocks.instance.addVoice.mockClear()
  ttsMocks.instance.synthWav.mockReset()
  ttsMocks.instance.synthWav.mockResolvedValue(new Blob(['WAV']))
  fetchMock = vi.fn(async (input: unknown) => {
    const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? input)
    if (url.includes('/sessions/end')) {
      return { ok: true, status: 200, json: async () => ({}) }
    }
    return { ok: true, status: 200, json: async () => ({ session_id: 'session-new' }) }
  })
  vi.stubGlobal('fetch', fetchMock)
  const chat = await chatMock()
  chat.__resetChat()
})

afterEach(() => {
  cleanup()
  audio.restore()
  resetSpeechDebugForTests()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('chat auto-play and replay', () => {
  it('auto-speaks a finished reply exactly once and never re-speaks equivalent snapshots', async () => {
    const chat = await chatMock()
    chat.__resetChat({
      status: 'ready',
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Hola' }] },
        assistantMessage(),
      ],
    })
    renderChat()

    await screen.findByText('¡Hola! ¿Qué tal?')
    await waitFor(() => expect(ttsMocks.instance.synthWav).toHaveBeenCalledTimes(1))
    expect(ttsMocks.instance.synthWav).toHaveBeenCalledWith('¡Hola! ¿Qué tal?', {
      voice: 'Alicia',
    })
    await waitFor(() => expect(FakeAudio.instances).toHaveLength(1))
    expect(FakeAudio.instances[0].play).toHaveBeenCalledTimes(1)

    // The AI SDK republishes cloned message arrays/status at stream end.
    // Equivalent content must not speak again (lastSpokenRef owns this).
    await act(async () => {
      chat.__publishChat({
        status: 'ready',
        messages: [
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Hola' }] },
          assistantMessage(),
        ],
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(ttsMocks.instance.synthWav).toHaveBeenCalledTimes(1)
    expect(FakeAudio.instances).toHaveLength(1)
  })

  it('keeps restored transcript history silent', async () => {
    navigation.search = 'session=session-restore'
    renderChat()

    await screen.findByText('¡Hola! ¿Qué tal?')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(ttsMocks.instance.synthWav).not.toHaveBeenCalled()
    expect(FakeAudio.instances).toHaveLength(0)
  })

  it('manual replay uses the same text/language/voice and releases auto playback', async () => {
    const chat = await chatMock()
    chat.__resetChat({ status: 'ready', messages: [assistantMessage()] })
    renderChat()

    await waitFor(() => expect(FakeAudio.instances).toHaveLength(1))
    const autoAudio = FakeAudio.instances[0]
    const autoUrl = audio.createObjectURL.mock.results[0].value as string
    await waitFor(() => expect(autoAudio.play).toHaveBeenCalledTimes(1))

    // Let auto playback finish so the replay control replaces the stop control.
    act(() => autoAudio.emitEnded())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Replay speech' })).toBeVisible())

    fireEvent.click(screen.getByRole('button', { name: 'Replay speech' }))

    await waitFor(() => expect(FakeAudio.instances).toHaveLength(2))
    const replayAudio = FakeAudio.instances[1]
    await waitFor(() => expect(replayAudio.play).toHaveBeenCalledTimes(1))
    expect(ttsMocks.instance.synthWav).toHaveBeenCalledTimes(2)
    expect(ttsMocks.instance.synthWav).toHaveBeenNthCalledWith(2, '¡Hola! ¿Qué tal?', {
      voice: 'Alicia',
    })
    expect(autoAudio.pause).toHaveBeenCalled()
    expect(audio.revokeObjectURL).toHaveBeenCalledWith(autoUrl)
    // Replay is not an auto-play trigger; the effect must not fire a third call.
    expect(FakeAudio.instances).toHaveLength(2)
  })

  it('replay during pending auto synthesis wins; the late auto resolution is silent', async () => {
    const autoSynth = deferred<Blob>()
    const replaySynth = deferred<Blob>()
    ttsMocks.instance.synthWav
      .mockReturnValueOnce(autoSynth.promise)
      .mockReturnValueOnce(replaySynth.promise)

    const chat = await chatMock()
    chat.__resetChat({ status: 'ready', messages: [assistantMessage()] })
    renderChat()

    await waitFor(() => expect(ttsMocks.instance.synthWav).toHaveBeenCalledTimes(1))
    const replayButton = await screen.findByRole('button', { name: 'Replay speech' })
    fireEvent.click(replayButton)
    await waitFor(() => expect(ttsMocks.instance.synthWav).toHaveBeenCalledTimes(2))

    // The explicit replay resolves first and owns playback.
    await act(async () => {
      replaySynth.resolve(new Blob(['REPLAY']))
      await Promise.resolve()
      await Promise.resolve()
    })
    await waitFor(() => expect(FakeAudio.instances).toHaveLength(1))
    const replayAudio = FakeAudio.instances[0]
    expect(replayAudio.play).toHaveBeenCalledTimes(1)

    // The auto call resolves late: no second element, no pause of replay.
    await act(async () => {
      autoSynth.resolve(new Blob(['AUTO']))
      await Promise.resolve()
      await Promise.resolve()
    })
    await waitFor(() => expect(replayAudio.play).toHaveBeenCalledTimes(1))
    expect(FakeAudio.instances).toHaveLength(1)
    expect(replayAudio.paused).toBe(false)
    expect(audio.createObjectURL).toHaveBeenCalledTimes(1)
  })

  it('ending a session during pending auto synthesis cancels the late audio', async () => {
    const autoSynth = deferred<Blob>()
    ttsMocks.instance.synthWav.mockReturnValueOnce(autoSynth.promise)
    navigation.search = 'session=session-restore'

    const chat = await chatMock()
    renderChat()

    // Restore establishes the session id; then a finished reply starts
    // auto-play, which is still synthesizing when the learner ends.
    const endTrigger = await screen.findByRole('button', { name: 'End session & recap' })
    act(() => {
      chat.__publishChat({ status: 'ready', messages: [assistantMessage('Nueva respuesta')] })
    })
    await waitFor(() => expect(ttsMocks.instance.synthWav).toHaveBeenCalledTimes(1))

    fireEvent.click(endTrigger)
    const confirm = await screen.findByRole('button', { name: 'End session' })
    await act(async () => {
      fireEvent.click(confirm)
      await Promise.resolve()
    })
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())

    await act(async () => {
      autoSynth.resolve(new Blob(['LATE']))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(FakeAudio.instances).toHaveLength(0)
    expect(audio.createObjectURL).not.toHaveBeenCalled()
  })

  it('auto-play rejection returns to the replay control and explicit replay recovers', async () => {
    FakeAudio.playMode = 'reject'
    const chat = await chatMock()
    chat.__resetChat({ status: 'ready', messages: [assistantMessage()] })
    renderChat()

    await waitFor(() => expect(FakeAudio.instances).toHaveLength(1))
    const rejected = FakeAudio.instances[0]
    await waitFor(() => expect(rejected.load).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: 'Stop speaking' })).toBeNull()
    const replayButton = screen.getByRole('button', { name: 'Replay speech' })

    FakeAudio.playMode = 'resolve'
    fireEvent.click(replayButton)

    await waitFor(() => expect(FakeAudio.instances).toHaveLength(2))
    const replayAudio = FakeAudio.instances[1]
    await waitFor(() => expect(replayAudio.play).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Stop speaking' })).toBeVisible(),
    )
  })
})