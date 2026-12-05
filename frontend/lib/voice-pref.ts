'use client'

import * as React from 'react'

import { ttsFor, voicesFor } from '@/lib/languages'

const VOICES_STORAGE_KEY = 'voca-tts-voices'

// Per-language voice preference, stored in localStorage: `{ es: 'Alicia',
// fr: 'Coralie' }`. Same external-store approach as the mute toggle in
// lib/use-speech.ts (useSyncExternalStore; toggling notifies local listeners,
// cross-tab changes arrive through the `storage` event). No SSR surprise: the
// server snapshot has no picks, so consumers render the language's default
// voice and re-render with the stored pick after hydration.

type VoicePrefs = Record<string, string>

const listeners = new Set<() => void>()

function subscribe(callback: () => void) {
  listeners.add(callback)
  window.addEventListener('storage', callback)
  return () => {
    listeners.delete(callback)
    window.removeEventListener('storage', callback)
  }
}

function readPrefs(): VoicePrefs {
  try {
    const raw = window.localStorage.getItem(VOICES_STORAGE_KEY)
    return raw ? (JSON.parse(raw) as VoicePrefs) : {}
  } catch {
    // Corrupted JSON or an unavailable store: defaults apply.
    return {}
  }
}

function writePrefs(prefs: VoicePrefs) {
  try {
    window.localStorage.setItem(VOICES_STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // Storage unavailable (private mode, quota): the pick stays per-session.
  }
  for (const listener of listeners) listener()
}

/**
 * The stored voice for a language, or undefined when none is stored (or the
 * stored name is no longer in that language's voice catalog — e.g. the model
 * changed). Callers fall back to the language's default voice.
 */
export function getVoicePref(lang: string): string | undefined {
  if (typeof window === 'undefined') return undefined
  const voice = readPrefs()[lang]
  return voice !== undefined && voicesFor(lang).includes(voice) ? voice : undefined
}

/** Persist the voice pick for a language; unknown names are ignored. */
export function setVoicePref(lang: string, voice: string) {
  if (!voicesFor(lang).includes(voice)) return
  writePrefs({ ...readPrefs(), [lang]: voice })
}

/** Reactive { voice, setVoice } for one language: the pick or the default. */
export function useVoicePref(lang: string): {
  voice: string
  setVoice: (voice: string) => void
} {
  const pref = React.useSyncExternalStore(
    subscribe,
    () => getVoicePref(lang),
    () => undefined, // Server snapshot: no pick → default voice (see above).
  )
  const setVoice = React.useCallback((voice: string) => setVoicePref(lang, voice), [lang])
  return { voice: pref ?? ttsFor(lang).voice, setVoice }
}
