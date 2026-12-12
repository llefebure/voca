import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { liveAudioElementCount, resetSpeechDebugForTests } from '@/lib/speech-debug'
import {
  deferred,
  FakeAudio,
  installFakeAudio,
  type FakeAudioHarness,
} from './helpers/fake-audio'

// use-speech's speak(): the gate → engine → voice → synthWav pipeline with
// its stale-cookie retry, plus the generation/arbiter playback lifecycle.
// The engine and gate are mocked; Audio and object URLs are controllable
// fakes so ordering/ownership is asserted exactly (no jsdom media noise).

const mocks = vi.hoisted(() => ({
  getTts: vi.fn(),
  voiceUrl: vi.fn((name: string) => `https://huggingface.co/gradium/phonon-voices/resolve/main/voices/${name}.safetensors`),
  ensureTtsSession: vi.fn(async () => true),
  resetTtsSession: vi.fn(),
}))

vi.mock('@/lib/phonon-tts', () => ({
  getTts: mocks.getTts,
  voiceUrl: mocks.voiceUrl,
}))

vi.mock('@/lib/tts-session', () => ({
  ensureTtsSession: mocks.ensureTtsSession,
  resetTtsSession: mocks.resetTtsSession,
}))

import { useSpeech } from '@/lib/use-speech'

function engineInstance(overrides?: { synthWav?: unknown; voices?: string[] }) {
  const instance = {
    voices: overrides?.voices ?? [],
    addVoice: vi.fn(async (name: string) => {
      instance.voices.push(name)
    }),
    synthWav: overrides?.synthWav ?? vi.fn(async () => new Blob(['WAV'])),
  }
  return instance
}

let audio: FakeAudioHarness

beforeEach(() => {
  audio = installFakeAudio()
  mocks.getTts.mockReset()
  mocks.voiceUrl.mockClear()
  mocks.ensureTtsSession.mockReset()
  mocks.ensureTtsSession.mockResolvedValue(true as never)
  mocks.resetTtsSession.mockClear()
  window.localStorage.clear()
  resetSpeechDebugForTests()
})

afterEach(() => {
  cleanup()
  audio.restore()
  resetSpeechDebugForTests()
  vi.restoreAllMocks()
})

describe('speak pipeline', () => {
  it('gates, loads the engine, and synthesizes with the default voice', async () => {
    const instance = engineInstance()
    mocks.getTts.mockResolvedValueOnce(instance)

    const { result } = renderHook(() => useSpeech())
    await act(async () => {
      await result.current.speak('m1', 'hola', 'es')
    })

    expect(mocks.ensureTtsSession).toHaveBeenCalledTimes(1)
    expect(mocks.getTts).toHaveBeenCalledWith('es')
    expect(instance.synthWav).toHaveBeenCalledWith('hola', { voice: 'Alicia' })
    await waitFor(() => expect(result.current.speakingId).toBe('m1'))
    expect(FakeAudio.instances).toHaveLength(1)
    expect(FakeAudio.instances[0].play).toHaveBeenCalledTimes(1)
    expect(liveAudioElementCount()).toBe(1)
  })

  it('lazy-fetches a non-default voice before synthesizing', async () => {
    const instance = engineInstance()
    mocks.getTts.mockResolvedValueOnce(instance)

    const { result } = renderHook(() => useSpeech())
    await act(async () => {
      await result.current.speak('m1', 'bonjour', 'fr', { voice: 'Hélène' })
    })

    expect(instance.addVoice).toHaveBeenCalledWith(
      'Hélène',
      'https://huggingface.co/gradium/phonon-voices/resolve/main/voices/Hélène.safetensors',
    )
    expect(instance.synthWav).toHaveBeenCalledWith('bonjour', { voice: 'Hélène' })
  })

  it('re-mints the gate and retries the whole pipeline when the engine load fails', async () => {
    // The checkpoint stream runs behind the voca_tts cookie but outside the
    // synthWav-only retry of the old shape: a first engine load 401s (stale
    // cookie, unchanged JWT — the gate memo short-circuits), so the reset /
    // re-mint must reach a fresh FULL load, not just a second synthWav.
    const instance = engineInstance()
    mocks.getTts.mockRejectedValueOnce(new Error('asset load failed (401)'))
    mocks.getTts.mockResolvedValueOnce(instance)

    const { result } = renderHook(() => useSpeech())
    await act(async () => {
      await result.current.speak('m1', 'hola', 'es')
    })

    expect(mocks.resetTtsSession).toHaveBeenCalledTimes(1)
    expect(mocks.ensureTtsSession).toHaveBeenCalledTimes(2)
    expect(mocks.getTts).toHaveBeenCalledTimes(2)
    expect(instance.synthWav).toHaveBeenCalledWith('hola', { voice: 'Alicia' })
    await waitFor(() => expect(result.current.speakingId).toBe('m1'))
  })

  it('also re-mints and retries when just the synthesis fails', async () => {
    const instance = engineInstance({
      synthWav: vi
        .fn()
        .mockRejectedValueOnce(new Error('TTS asset failed (401)'))
        .mockResolvedValueOnce(new Blob(['WAV'])),
    })
    mocks.getTts.mockResolvedValue(instance) // both loads resolve

    const { result } = renderHook(() => useSpeech())
    await act(async () => {
      await result.current.speak('m1', 'hola', 'es')
    })

    expect(mocks.resetTtsSession).toHaveBeenCalledTimes(1)
    expect(mocks.ensureTtsSession).toHaveBeenCalledTimes(2)
    expect(instance.synthWav).toHaveBeenCalledTimes(2)
    expect(instance.synthWav).toHaveBeenLastCalledWith('hola', { voice: 'Alicia' })
    await waitFor(() => expect(result.current.speakingId).toBe('m1'))
  })

  it('gives up after exactly one retry, silently', async () => {
    mocks.getTts.mockRejectedValue(new Error('still failing'))

    const { result } = renderHook(() => useSpeech())
    await act(async () => {
      await result.current.speak('m1', 'hola', 'es')
    })

    expect(mocks.ensureTtsSession).toHaveBeenCalledTimes(2)
    expect(mocks.getTts).toHaveBeenCalledTimes(2)
    expect(result.current.speakingId).toBeNull()
    expect(FakeAudio.instances).toHaveLength(0)
    expect(liveAudioElementCount()).toBe(0)
  })
})

describe('latest-call-wins playback lifecycle', () => {
  it('auto-style playback then replay of the same id uses one path and one live element', async () => {
    const instance = engineInstance()
    mocks.getTts.mockResolvedValue(instance)

    const { result } = renderHook(() => useSpeech())
    await act(async () => {
      await result.current.speak('m1', 'hola', 'es')
    })
    const first = FakeAudio.instances[0]
    const firstUrl = audio.createObjectURL.mock.results[0].value as string

    await act(async () => {
      await result.current.speak('m1', 'hola', 'es')
    })
    const second = FakeAudio.instances[1]
    const secondUrl = audio.createObjectURL.mock.results[1].value as string

    // Same synthesis path/text/voice; the first element is fully released
    // before the replay plays, and exactly one element remains live.
    expect(instance.synthWav).toHaveBeenNthCalledWith(1, 'hola', { voice: 'Alicia' })
    expect(instance.synthWav).toHaveBeenNthCalledWith(2, 'hola', { voice: 'Alicia' })
    expect(first.pause).toHaveBeenCalled()
    expect(first.load).toHaveBeenCalled()
    expect(audio.revokeObjectURL).toHaveBeenCalledWith(firstUrl)
    expect(audio.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(second.play).toHaveBeenCalledTimes(1)
    expect(first.paused).toBe(true)
    expect(second.paused).toBe(false)
    expect(result.current.speakingId).toBe('m1')
    expect(liveAudioElementCount()).toBe(1)
    expect(secondUrl).not.toBe(firstUrl)
  })

  it('discards an older call that resolves after the newer call', async () => {
    const firstSynth = deferred<Blob>()
    const secondSynth = deferred<Blob>()
    const instance = engineInstance({
      synthWav: vi
        .fn()
        .mockReturnValueOnce(firstSynth.promise)
        .mockReturnValueOnce(secondSynth.promise),
    })
    mocks.getTts.mockResolvedValue(instance)

    const { result } = renderHook(() => useSpeech())
    let firstSpeak!: Promise<void>
    act(() => {
      firstSpeak = result.current.speak('m1', 'hola', 'es')
    })
    await waitFor(() => expect(instance.synthWav).toHaveBeenCalledTimes(1))

    let secondSpeak!: Promise<void>
    act(() => {
      secondSpeak = result.current.speak('m1', 'hola', 'es')
    })
    await waitFor(() => expect(instance.synthWav).toHaveBeenCalledTimes(2))

    // The replay resolves first and starts playback.
    await act(async () => {
      secondSynth.resolve(new Blob(['NEW']))
      await secondSpeak
    })
    expect(FakeAudio.instances).toHaveLength(1)
    const current = FakeAudio.instances[0]
    expect(current.play).toHaveBeenCalledTimes(1)

    // The auto call resolves late: no element, no play(), and it must not
    // pause/clear the replay that is already speaking.
    await act(async () => {
      firstSynth.resolve(new Blob(['OLD']))
      await firstSpeak
    })
    expect(FakeAudio.instances).toHaveLength(1)
    expect(current.play).toHaveBeenCalledTimes(1)
    expect(current.paused).toBe(false)
    expect(result.current.speakingId).toBe('m1')
    expect(audio.createObjectURL).toHaveBeenCalledTimes(1)
  })

  it('does not let an older call play just because it resolves while the newer call is pending', async () => {
    const firstSynth = deferred<Blob>()
    const secondSynth = deferred<Blob>()
    const instance = engineInstance({
      synthWav: vi
        .fn()
        .mockReturnValueOnce(firstSynth.promise)
        .mockReturnValueOnce(secondSynth.promise),
    })
    mocks.getTts.mockResolvedValue(instance)

    const { result } = renderHook(() => useSpeech())
    let firstSpeak!: Promise<void>
    act(() => {
      firstSpeak = result.current.speak('m1', 'hola', 'es')
    })
    await waitFor(() => expect(instance.synthWav).toHaveBeenCalledTimes(1))

    let secondSpeak!: Promise<void>
    act(() => {
      secondSpeak = result.current.speak('m1', 'hola', 'es')
    })
    await waitFor(() => expect(instance.synthWav).toHaveBeenCalledTimes(2))

    // The older synthesis wins its own race, but the newer call already owns
    // playback — the stale resolution must stay silent.
    await act(async () => {
      firstSynth.resolve(new Blob(['OLD']))
      await firstSpeak
    })
    expect(FakeAudio.instances).toHaveLength(0)
    expect(audio.createObjectURL).not.toHaveBeenCalled()

    await act(async () => {
      secondSynth.resolve(new Blob(['NEW']))
      await secondSpeak
    })
    expect(FakeAudio.instances).toHaveLength(1)
    expect(FakeAudio.instances[0].play).toHaveBeenCalledTimes(1)
    expect(result.current.speakingId).toBe('m1')
  })

  it('stop() while synthesis is pending prevents construction/play and retry', async () => {
    const synth = deferred<Blob>()
    const instance = engineInstance({ synthWav: vi.fn(() => synth.promise) })
    mocks.getTts.mockResolvedValue(instance)

    const { result } = renderHook(() => useSpeech())
    let pending!: Promise<void>
    act(() => {
      pending = result.current.speak('m1', 'hola', 'es')
    })
    await waitFor(() => expect(instance.synthWav).toHaveBeenCalledTimes(1))

    act(() => result.current.stop())
    await act(async () => {
      synth.resolve(new Blob(['LATE']))
      await pending
    })

    expect(FakeAudio.instances).toHaveLength(0)
    expect(audio.createObjectURL).not.toHaveBeenCalled()
    expect(result.current.speakingId).toBeNull()
    expect(mocks.resetTtsSession).not.toHaveBeenCalled()
    expect(liveAudioElementCount()).toBe(0)
  })

  it('mute toggle while synthesis is pending cancels the late audio', async () => {
    const synth = deferred<Blob>()
    const instance = engineInstance({ synthWav: vi.fn(() => synth.promise) })
    mocks.getTts.mockResolvedValue(instance)

    const { result } = renderHook(() => useSpeech())
    let pending!: Promise<void>
    act(() => {
      pending = result.current.speak('m1', 'hola', 'es')
    })
    await waitFor(() => expect(instance.synthWav).toHaveBeenCalledTimes(1))

    act(() => result.current.toggleMuted())
    expect(result.current.muted).toBe(true)
    await act(async () => {
      synth.resolve(new Blob(['LATE']))
      await pending
    })

    expect(FakeAudio.instances).toHaveLength(0)
    expect(result.current.speakingId).toBeNull()
  })

  it('unmount while synthesis is pending cancels the late audio', async () => {
    const synth = deferred<Blob>()
    const instance = engineInstance({ synthWav: vi.fn(() => synth.promise) })
    mocks.getTts.mockResolvedValue(instance)

    const { result, unmount } = renderHook(() => useSpeech())
    let pending!: Promise<void>
    act(() => {
      pending = result.current.speak('m1', 'hola', 'es')
    })
    await waitFor(() => expect(instance.synthWav).toHaveBeenCalledTimes(1))

    unmount()
    await act(async () => {
      synth.resolve(new Blob(['LATE']))
      await pending
    })

    expect(FakeAudio.instances).toHaveLength(0)
    expect(audio.createObjectURL).not.toHaveBeenCalled()
    expect(liveAudioElementCount()).toBe(0)
  })

  it('play() rejection clears speaking state and releases element/URL; replay recovers', async () => {
    const instance = engineInstance()
    mocks.getTts.mockResolvedValue(instance)
    FakeAudio.playMode = 'reject'

    const { result } = renderHook(() => useSpeech())
    await act(async () => {
      await result.current.speak('m1', 'hola', 'es')
    })

    const rejected = FakeAudio.instances[0]
    expect(rejected.play).toHaveBeenCalledTimes(1)
    expect(result.current.speakingId).toBeNull()
    expect(rejected.pause).toHaveBeenCalled()
    expect(rejected.load).toHaveBeenCalled()
    expect(rejected.onended).toBeNull()
    expect(audio.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(liveAudioElementCount()).toBe(0)

    FakeAudio.playMode = 'resolve'
    await act(async () => {
      await result.current.speak('m1', 'hola', 'es')
    })
    expect(FakeAudio.instances).toHaveLength(2)
    expect(FakeAudio.instances[1].play).toHaveBeenCalledTimes(1)
    expect(result.current.speakingId).toBe('m1')
    expect(liveAudioElementCount()).toBe(1)
  })

  it('stale ended/error events from a replaced element never touch current playback', async () => {
    const instance = engineInstance()
    mocks.getTts.mockResolvedValue(instance)

    const { result } = renderHook(() => useSpeech())
    await act(async () => {
      await result.current.speak('m1', 'hola', 'es')
    })
    const first = FakeAudio.instances[0]
    const staleEnded = first.onended
    const staleError = first.onerror

    await act(async () => {
      await result.current.speak('m1', 'hola', 'es')
    })
    const current = FakeAudio.instances[1]
    expect(current.paused).toBe(false)

    act(() => {
      staleEnded?.(new Event('ended'))
      staleError?.(new Event('error'))
    })

    expect(current.paused).toBe(false)
    expect(current.play).toHaveBeenCalledTimes(1)
    expect(result.current.speakingId).toBe('m1')
    expect(audio.revokeObjectURL).not.toHaveBeenCalledWith(
      audio.createObjectURL.mock.results[1].value,
    )
    expect(liveAudioElementCount()).toBe(1)

    // The current element's own ended event still releases normally.
    act(() => current.emitEnded())
    expect(result.current.speakingId).toBeNull()
    expect(current.pause).toHaveBeenCalled()
    expect(audio.revokeObjectURL).toHaveBeenCalledTimes(2)
    expect(liveAudioElementCount()).toBe(0)
  })

  it('the current element error event releases playback and clears speaking state', async () => {
    const instance = engineInstance()
    mocks.getTts.mockResolvedValue(instance)

    const { result } = renderHook(() => useSpeech())
    await act(async () => {
      await result.current.speak('m1', 'hola', 'es')
    })
    const current = FakeAudio.instances[0]
    const url = audio.createObjectURL.mock.results[0].value as string
    expect(result.current.speakingId).toBe('m1')

    act(() => current.emitError())

    expect(result.current.speakingId).toBeNull()
    expect(current.pause).toHaveBeenCalled()
    expect(current.load).toHaveBeenCalled()
    expect(audio.revokeObjectURL).toHaveBeenCalledWith(url)
    expect(liveAudioElementCount()).toBe(0)
  })

  it('stop() during playback releases the element and URL immediately', async () => {
    const instance = engineInstance()
    mocks.getTts.mockResolvedValue(instance)

    const { result } = renderHook(() => useSpeech())
    await act(async () => {
      await result.current.speak('m1', 'hola', 'es')
    })
    const current = FakeAudio.instances[0]
    const url = audio.createObjectURL.mock.results[0].value as string

    act(() => result.current.stop())

    expect(result.current.speakingId).toBeNull()
    expect(current.pause).toHaveBeenCalled()
    expect(current.load).toHaveBeenCalled()
    expect(audio.revokeObjectURL).toHaveBeenCalledWith(url)
    expect(current.onended).toBeNull()
    expect(current.onerror).toBeNull()
    expect(liveAudioElementCount()).toBe(0)
  })
})

describe('cross-instance playback arbitration', () => {
  it('newest hook claims playback: prior audio pauses and its speaking id clears', async () => {
    const instance = engineInstance()
    mocks.getTts.mockResolvedValue(instance)

    const chat = renderHook(() => useSpeech())
    const preview = renderHook(() => useSpeech())

    await act(async () => {
      await chat.result.current.speak('m1', 'hola', 'es')
    })
    const chatAudio = FakeAudio.instances[0]
    expect(chat.result.current.speakingId).toBe('m1')

    await act(async () => {
      await preview.result.current.speak('voice-preview', 'Bonjour', 'fr', {
        voice: 'Hélène',
        force: true,
      })
    })

    const previewAudio = FakeAudio.instances[1]
    expect(chatAudio.paused).toBe(true)
    expect(chat.result.current.speakingId).toBeNull()
    expect(previewAudio.paused).toBe(false)
    expect(preview.result.current.speakingId).toBe('voice-preview')
    expect(liveAudioElementCount()).toBe(1)
  })

  it('a late resolution from the preempted hook stays silent', async () => {
    const chatSynth = deferred<Blob>()
    const previewSynth = deferred<Blob>()
    const instance = engineInstance({
      synthWav: vi
        .fn()
        .mockReturnValueOnce(chatSynth.promise)
        .mockReturnValueOnce(previewSynth.promise),
    })
    mocks.getTts.mockResolvedValue(instance)

    const chat = renderHook(() => useSpeech())
    const preview = renderHook(() => useSpeech())

    let chatSpeak!: Promise<void>
    act(() => {
      chatSpeak = chat.result.current.speak('m1', 'hola', 'es')
    })
    await waitFor(() => expect(instance.synthWav).toHaveBeenCalledTimes(1))

    let previewSpeak!: Promise<void>
    act(() => {
      previewSpeak = preview.result.current.speak('voice-preview', 'Bonjour', 'fr', {
        voice: 'Hélène',
        force: true,
      })
    })
    await waitFor(() => expect(instance.synthWav).toHaveBeenCalledTimes(2))

    await act(async () => {
      previewSynth.resolve(new Blob(['PREVIEW']))
      await previewSpeak
    })
    expect(FakeAudio.instances).toHaveLength(1)
    expect(preview.result.current.speakingId).toBe('voice-preview')

    await act(async () => {
      chatSynth.resolve(new Blob(['CHAT']))
      await chatSpeak
    })
    expect(FakeAudio.instances).toHaveLength(1)
    expect(FakeAudio.instances[0].paused).toBe(false)
    expect(chat.result.current.speakingId).toBeNull()
    expect(preview.result.current.speakingId).toBe('voice-preview')
  })

  it('forced preview still plays while muted', async () => {
    window.localStorage.setItem('voca-tts-muted', '1')
    const instance = engineInstance()
    mocks.getTts.mockResolvedValue(instance)

    const { result } = renderHook(() => useSpeech())
    expect(result.current.muted).toBe(true)

    await act(async () => {
      await result.current.speak('voice-preview', 'Bonjour', 'fr', {
        voice: 'Hélène',
        force: true,
      })
    })

    expect(instance.synthWav).toHaveBeenCalledWith('Bonjour', { voice: 'Hélène' })
    expect(FakeAudio.instances).toHaveLength(1)
    expect(FakeAudio.instances[0].play).toHaveBeenCalledTimes(1)
    expect(result.current.speakingId).toBe('voice-preview')
  })
})