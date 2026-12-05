import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { VoicePicker } from '@/components/voice-picker'
import { getVoicePref } from '@/lib/voice-pref'

// RTL's auto-cleanup needs a global afterEach (vitest here runs without
// globals, matching the other component tests — cleanup manually).
afterEach(() => {
  cleanup()
  window.localStorage.clear()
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
})
