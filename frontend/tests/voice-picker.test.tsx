import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { VoicePicker } from '@/components/voice-picker'
import { previewLine } from '@/lib/languages'
import { getVoicePref } from '@/lib/voice-pref'

// The preview path is browser-side now: speak() calls the phonon-tts engine
// (synthWav) with the picked voice. Both the engine module and the gate are
// mocked — no wasm, no fetch, no supabase in this suite.
const ttsMocks = vi.hoisted(() => {
  const instance = {
    voices: [] as string[],
    addVoice: vi.fn(async (name: string) => {
      instance.voices.push(name)
    }),
    synthWav: vi.fn(async () => new Blob(['FAKE_WAV'])),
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

beforeEach(() => {
  ttsMocks.getTts.mockClear()
  ttsMocks.instance.voices.length = 0
  ttsMocks.instance.addVoice.mockClear()
  ttsMocks.instance.synthWav.mockClear()
})

// RTL's auto-cleanup needs a global afterEach (vitest here runs without
// globals, matching the other component tests — cleanup manually).
afterEach(() => {
  cleanup()
  window.localStorage.clear()
  vi.unstubAllGlobals()
})

describe('VoicePicker', () => {
  it('renders a trigger labelled with the current default voice', () => {
    render(<VoicePicker lang="fr" />)
    expect(screen.getByLabelText(/Speech voice/)).toHaveTextContent('Coralie')
  })

  it('opens, lists the language\'s native voices, and persists a new pick', () => {
    render(<VoicePicker lang="fr" />)
    const trigger = screen.getByLabelText(/Speech voice/)

    // Base UI menus open on press.
    fireEvent.pointerDown(trigger)
    fireEvent.pointerUp(trigger)
    fireEvent.click(trigger)

    expect(screen.getByText('Hélène')).toBeInTheDocument()
    expect(screen.getByText('Arnaud')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Hélène'))

    expect(getVoicePref('fr')).toBe('Hélène')
    expect(screen.getByLabelText(/Speech voice/)).toHaveTextContent('Hélène')
  })

  it('previews a pick through the browser engine with the picked voice', async () => {
    render(<VoicePicker lang="fr" />)
    const trigger = screen.getByLabelText(/Speech voice/)

    fireEvent.pointerDown(trigger)
    fireEvent.pointerUp(trigger)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByText('Hélène'))

    await waitFor(() => expect(ttsMocks.instance.synthWav).toHaveBeenCalledTimes(1))
    expect(ttsMocks.instance.synthWav).toHaveBeenCalledWith(previewLine('fr'), {
      voice: 'Hélène',
    })
    // A non-default pick is fetched lazily from its Hugging Face resolve file.
    expect(ttsMocks.instance.addVoice).toHaveBeenCalledWith(
      'Hélène',
      'https://huggingface.co/gradium/phonon-voices/resolve/main/voices/fake-Hélène.safetensors',
    )
    expect(ttsMocks.getTts).toHaveBeenCalledWith('fr')
  })
})
