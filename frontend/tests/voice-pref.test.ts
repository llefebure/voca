import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { getVoicePref, setVoicePref, useVoicePref } from '@/lib/voice-pref'

// The voice pick is a per-language localStorage preference (see
// lib/voice-pref.ts). jsdom provides a real localStorage per test file.
afterEach(() => {
  window.localStorage.clear()
})

describe('voice pref', () => {
  it('defaults to the language\'s pinned ttsFor voice when nothing is stored', () => {
    expect(voicePrefValue('es').voice).toBe('Alicia')
    expect(voicePrefValue('fr').voice).toBe('Coralie')
  })

  it('persists a pick and reads it back reactively', () => {
    const { result } = renderHook(() => useVoicePref('fr'))
    expect(result.current.voice).toBe('Coralie')

    act(() => {
      result.current.setVoice('Hélène')
    })

    expect(result.current.voice).toBe('Hélène')
    expect(getVoicePref('fr')).toBe('Hélène')
    // Other languages are unaffected (picks are per-language).
    expect(getVoicePref('es')).toBeUndefined()
  })

  it('ignores unknown voice names', () => {
    setVoicePref('fr', 'Easton')
    expect(getVoicePref('fr')).toBeUndefined()
    setVoicePref('fr', 'Arnaud')
    expect(getVoicePref('fr')).toBe('Arnaud')
  })

  it('falls back to the default when a stored name leaves the catalog', () => {
    // Simulate a stale pick (e.g. the model's catalog changed).
    window.localStorage.setItem('voca-tts-voices', JSON.stringify({ es: 'OldVoice' }))

    expect(getVoicePref('es')).toBeUndefined()
    expect(voicePrefValue('es').voice).toBe('Alicia')

    // A valid pick alongside the stale one still works (per-language keys).
    window.localStorage.setItem('voca-tts-voices', JSON.stringify({ es: 'OldVoice', fr: 'Lilou' }))
    expect(getVoicePref('fr')).toBe('Lilou')
    expect(getVoicePref('es')).toBeUndefined()
  })
})

/** Render useVoicePref and return its latest value (helper for the tests). */
function voicePrefValue(lang: string): { voice: string; setVoice: (v: string) => void } {
  const { result } = renderHook(() => useVoicePref(lang))
  return result.current
}
