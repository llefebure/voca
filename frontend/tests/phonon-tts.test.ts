import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The per-language memo is real module state: each test gets a fresh module
// registry (resetModules + dynamic import below), while the hoisted
// `phonon-tts` mock stays shared across the resets.
const mocks = vi.hoisted(() => {
  const instance = {
    addVoice: vi.fn(async () => {}),
    synthWav: vi.fn(async () => new Blob(['WAV'])),
  }
  return { instance, load: vi.fn(async () => instance) }
})

vi.mock('phonon-tts', () => ({
  PhononTTS: { load: mocks.load },
}))

import { voiceUrl } from '@/lib/phonon-tts'

const VOICES_BASE = 'https://huggingface.co/gradium/phonon-voices/resolve/main'
const ASSETS_BASE = '/api/tts-assets'

beforeEach(() => {
  mocks.load.mockClear()
  vi.resetModules()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function freshLib(): Promise<typeof import('@/lib/phonon-tts')> {
  return import('@/lib/phonon-tts')
}

describe('getTts', () => {
  it('loads the Spanish model once: checkpoints from the same-origin proxy, the default voice from HF', async () => {
    const { getTts } = await freshLib()
    await getTts('es')

    expect(mocks.load).toHaveBeenCalledTimes(1)
    expect(mocks.load).toHaveBeenCalledWith({
      lang: 'es',
      quant: 'q8',
      device: 'auto',
      threads: 'auto',
      model: {
        config: `${ASSETS_BASE}/phonon-40m-multilingual/config.json`,
        tokenizer: `${ASSETS_BASE}/phonon-40m-multilingual/tokenizer.json`,
        weights: { q8: `${ASSETS_BASE}/phonon-40m-multilingual/model.q8.gguf` },
        voices: { Alicia: `${VOICES_BASE}/voices/4701YgRXjkBcg6sL.safetensors` },
        defaultVoice: 'Alicia',
      },
    })
  })

  it('memoizes per language: a second call does not re-load', async () => {
    const { getTts } = await freshLib()
    const first = await getTts('es')
    const second = await getTts('es')

    expect(mocks.load).toHaveBeenCalledTimes(1)
    expect(second).toBe(first)
  })

  it('keeps separate instances per language', async () => {
    const { getTts } = await freshLib()
    await getTts('es')
    await getTts('fr')

    expect(mocks.load).toHaveBeenCalledTimes(2)
    expect(mocks.load).toHaveBeenLastCalledWith(
      expect.objectContaining({
        lang: 'fr',
        model: expect.objectContaining({ defaultVoice: 'Coralie' }),
      }),
    )
  })

  it('evicts a failed load so a later attempt retries', async () => {
    const { getTts } = await freshLib()
    mocks.load.mockRejectedValueOnce(new Error('boom'))
    await expect(getTts('es')).rejects.toThrow('boom')

    await getTts('es')

    expect(mocks.load).toHaveBeenCalledTimes(2)
  })
})

describe('voiceUrl', () => {
  it('builds the stable HF resolve URL from the file-id map', () => {
    expect(voiceUrl('Coralie')).toBe(`${VOICES_BASE}/voices/ZeSg853xFACESHHI.safetensors`)
    expect(voiceUrl('Lucía-Sol')).toBe(
      `${VOICES_BASE}/voices/3p0eIGbkmny71GlA.safetensors`,
    )
  })

  it('refuses names outside the picker catalogs', () => {
    expect(() => voiceUrl('Not A Voice')).toThrow(/Not A Voice/)
  })
})
