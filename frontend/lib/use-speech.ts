'use client'

import * as React from 'react'

import { DEFAULT_LANGUAGE, type LanguageCode, ttsFor } from '@/lib/languages'
import { getTts, voiceUrl } from '@/lib/phonon-tts'
import { ensureTtsSession, resetTtsSession } from '@/lib/tts-session'
import { getVoicePref } from '@/lib/voice-pref'

const MUTED_STORAGE_KEY = 'voca-tts-muted'

/**
 * Gate → engine (cached after the first load) → lazy voice fetch → one
 * wait-then-play `synthWav`. A failed synth usually means the short-lived
 * `voca_tts` cookie expired mid-conversation: clear the gate memo, re-mint,
 * retry exactly once — the caller swallows anything still failing.
 */
async function synthWavBlob(
  language: LanguageCode | 'en',
  text: string,
  voice: string,
): Promise<Blob> {
  await ensureTtsSession()
  const tts = await getTts(language)
  if (voice !== ttsFor(language).voice && !tts.voices.includes(voice)) {
    await tts.addVoice(voice, voiceUrl(voice))
  }
  try {
    return await tts.synthWav(text, { voice })
  } catch {
    resetTtsSession()
    await ensureTtsSession()
    return tts.synthWav(text, { voice })
  }
}

// The muted preference lives in localStorage, an external store. Toggling in
// this tab notifies local listeners (no `storage` event fires in the writing
// document); cross-tab changes come through the `storage` event.
const mutedListeners = new Set<() => void>()

function subscribeMuted(callback: () => void) {
  mutedListeners.add(callback)
  window.addEventListener('storage', callback)
  return () => {
    mutedListeners.delete(callback)
    window.removeEventListener('storage', callback)
  }
}

function readMutedSnapshot(): boolean {
  return window.localStorage.getItem(MUTED_STORAGE_KEY) === '1'
}

/**
 * Speech playback for tutor messages: auto-speaks each finished reply (unless
 * muted), can replay a specific message, and stops whatever is playing.
 * Speech is synthesized in the browser (phonon-tts: checkpoint + voices
 * stream/fetch once, then cache — see lib/phonon-tts.ts); the target language
 * selects the default voice (lib/languages.ts) and the user's per-language
 * voice pick rides along (lib/voice-pref.ts), lazy-fetched on first use.
 * `speak` takes `{ voice, force }` options: a forced call plays even while
 * muted (voice-picker previews).
 */
export function useSpeech() {
  // Read localStorage through useSyncExternalStore so no server/client branch
  // taints the hydrated HTML: React hydrates with the server snapshot
  // (unmuted) and re-renders with the persisted value afterwards — a localStorage
  // read in a state initializer would instead render a different icon client-
  // side on the first pass (hydration mismatch on the mute button).
  const muted = React.useSyncExternalStore(subscribeMuted, readMutedSnapshot, () => false)
  const [speakingId, setSpeakingId] = React.useState<string | null>(null)
  const audioRef = React.useRef<HTMLAudioElement | null>(null)
  const urlRef = React.useRef<string | null>(null)

  const stop = React.useCallback(() => {
    audioRef.current?.pause()
    audioRef.current = null
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current)
      urlRef.current = null
    }
    setSpeakingId(null)
  }, [])

  const speak = React.useCallback(
    async (
      id: string,
      text: string,
      lang?: string,
      options?: { voice?: string; force?: boolean },
    ) => {
      if (!text.trim()) return
      // Auto-speech respects the mute toggle; explicit previews (voice picker)
      // play regardless — the user asked for audio right now.
      if (muted && !options?.force) return
      stop()
      try {
        const language = (lang ?? DEFAULT_LANGUAGE) as LanguageCode | 'en'
        const voice = options?.voice ?? getVoicePref(lang ?? DEFAULT_LANGUAGE) ?? ttsFor(language).voice
        const blob = await synthWavBlob(language, text, voice)
        const url = URL.createObjectURL(blob)
        const audio = new Audio(url)
        audioRef.current = audio
        urlRef.current = url
        setSpeakingId(id)
        audio.onended = () => {
          if (audioRef.current === audio) stop()
        }
        await audio.play()
      } catch {
        // Autoplay restrictions, a failed synthesis, or a network hiccup: stay silent.
      }
    },
    [muted, stop],
  )

  const toggleMuted = React.useCallback(() => {
    const next = !readMutedSnapshot()
    window.localStorage.setItem(MUTED_STORAGE_KEY, next ? '1' : '0')
    if (next) stop()
    for (const listener of mutedListeners) listener()
  }, [stop])

  React.useEffect(() => stop, [stop])

  return { muted, toggleMuted, speakingId, speak, stop }
}
