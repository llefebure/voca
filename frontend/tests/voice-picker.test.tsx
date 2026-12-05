import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { VoicePicker } from '@/components/voice-picker'
import { previewLine } from '@/lib/languages'
import { getVoicePref } from '@/lib/voice-pref'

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

  it('previews a pick with the canned intro line through /api/tts', async () => {
    const ttsCalls: Array<{ body: { text: string; lang: string; voice: string } }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        ttsCalls.push({ body: JSON.parse(String(init?.body)) })
        return new Response('FAKE_WAV', { status: 200 })
      }),
    )

    render(<VoicePicker lang="fr" />)
    const trigger = screen.getByLabelText(/Speech voice/)

    fireEvent.pointerDown(trigger)
    fireEvent.pointerUp(trigger)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByText('Hélène'))

    await waitFor(() => expect(ttsCalls).toHaveLength(1))
    expect(ttsCalls[0].body).toEqual({
      text: previewLine('fr'),
      lang: 'fr',
      voice: 'Hélène',
    })
  })
})
