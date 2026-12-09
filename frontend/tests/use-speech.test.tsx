import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// use-speech's speak(): the gate → engine → voice → synthWav pipeline with
// its stale-cookie retry. The engine module and the gate are mocked (the
// contract under test is the use-speech orchestration: WHICH calls happen and
// in what order); Audio is the real jsdom element (play() logs "Not
// implemented" — tolerated noise, same as the other suites).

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

function engineInstance(overrides?: Partial<{ synthWav: unknown; voices: string[] }>) {
  const instance = {
    voices: overrides?.voices ?? [],
    addVoice: vi.fn(async (name: string) => {
      instance.voices.push(name)
    }),
    synthWav: overrides?.synthWav ?? vi.fn(async () => new Blob(['WAV'])),
  }
  return instance
}

beforeEach(() => {
  mocks.getTts.mockReset()
  mocks.voiceUrl.mockClear()
  mocks.ensureTtsSession.mockReset()
  mocks.ensureTtsSession.mockResolvedValue(true as never)
  mocks.resetTtsSession.mockClear()
  window.localStorage.clear()
})

afterEach(() => {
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
  })
})
