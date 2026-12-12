'use client'

import * as React from 'react'

import { DEFAULT_LANGUAGE, type LanguageCode, ttsFor } from '@/lib/languages'
import { getTts, voiceUrl } from '@/lib/phonon-tts'
import {
  adjustLiveAudioElements,
  liveAudioElementCount,
  speechDebugEngine,
  speechDebugEnabled,
  speechDebugLog,
  speechDebugNow,
  speechDebugPlayback,
  speechDebugUserActivation,
} from '@/lib/speech-debug'
import { ensureTtsSession, resetTtsSession } from '@/lib/tts-session'
import { getVoicePref } from '@/lib/voice-pref'

const MUTED_STORAGE_KEY = 'voca-tts-muted'

/** Sentinel: a newer speak()/stop() superseded this call — not a failure. */
const STALE_SPEAK = Symbol('stale-speak')

type ArbiterClaim = {
  id: number
  token: object
  /** Stops the hook instance that owns this claim (in-flight or playing). */
  stop: () => void
}

/**
 * One playback owner for the whole tab. VoicePicker calls useSpeech() in a
 * separate hook instance from the chat, so a per-hook guard alone still lets
 * a preview overlap auto-play/replay. Newest speak() wins globally; the
 * previous owner's stop() invalidates both its in-flight synthesis and its
 * element. Claims are identity-checked so a late release cannot clear a
 * newer owner.
 */
let activeArbiter: ArbiterClaim | null = null
let nextArbiterId = 0

function claimPlayback(stop: () => void): ArbiterClaim {
  const claim: ArbiterClaim = { id: ++nextArbiterId, token: {}, stop }
  const previous = activeArbiter
  // Install the new owner first: the previous owner's stop() releases its
  // own claim by identity and must not clear this one.
  activeArbiter = claim
  if (previous) {
    speechDebugLog('arbiter:preempt', { fromClaimId: previous.id, toClaimId: claim.id })
    try {
      previous.stop()
    } catch {
      // A stale owner must never prevent the newest speak() from proceeding.
    }
  }
  speechDebugLog('arbiter:claim', {
    claimId: claim.id,
    liveAudioElements: liveAudioElementCount(),
  })
  return claim
}

function isArbiterCurrent(claim: ArbiterClaim): boolean {
  return activeArbiter?.token === claim.token
}

function releaseArbiter(claim: ArbiterClaim): void {
  if (!isArbiterCurrent(claim)) return
  activeArbiter = null
  speechDebugLog('arbiter:release', {
    claimId: claim.id,
    liveAudioElements: liveAudioElementCount(),
  })
}

type SpeakContext = {
  messageId: string
  textLength: number
  language: LanguageCode | 'en'
  voice: string
  generation: number
  claimId: number
}

type PlaybackRecord = {
  generation: number
  claim: ArbiterClaim
  audio: HTMLAudioElement
  url: string
  released: boolean
  detachDebugEvents: () => void
}

function errorName(error: unknown): string {
  if (error instanceof Error) return error.name || 'Error'
  try {
    if (typeof error === 'object' && error !== null && 'name' in error) {
      return String((error as { name: unknown }).name)
    }
  } catch {
    // Ignore.
  }
  return 'UnknownError'
}

/**
 * The whole cookie-backed pipeline: gate → engine load (checkpoint stream,
 * cached after the first) → lazy voice fetch → wait-then-play `synthWav`.
 * `isCurrent` is checked after every await so stop/mute/unmount/a newer
 * speak() cannot be followed by a late element or play().
 */
async function speakPipeline(
  language: LanguageCode | 'en',
  text: string,
  voice: string,
  isCurrent: () => boolean,
  context: SpeakContext,
): Promise<Blob> {
  speechDebugLog('pipeline:start', { ...context })
  await ensureTtsSession()
  if (!isCurrent()) throw STALE_SPEAK
  const tts = await getTts(language)
  if (!isCurrent()) throw STALE_SPEAK
  speechDebugLog('engine:ready', { ...context, ...speechDebugEngine(tts) })
  if (voice !== ttsFor(language).voice && !tts.voices.includes(voice)) {
    await tts.addVoice(voice, voiceUrl(voice))
    if (!isCurrent()) throw STALE_SPEAK
  }
  speechDebugLog('synthesis:start', { ...context })
  const startedAt = speechDebugNow()
  try {
    const blob = await tts.synthWav(text, { voice })
    if (!isCurrent()) throw STALE_SPEAK
    speechDebugLog('synthesis:end', {
      ...context,
      durationMs: Math.round((speechDebugNow() - startedAt) * 10) / 10,
      blobBytes: blob.size,
    })
    return blob
  } catch (error) {
    if (error !== STALE_SPEAK) {
      speechDebugLog('synthesis:error', {
        ...context,
        durationMs: Math.round((speechDebugNow() - startedAt) * 10) / 10,
        error: errorName(error),
      })
    }
    throw error
  }
}

/**
 * Any failure in the pipeline re-mints the cookie once and reruns all of it.
 * The `voca_tts` cookie backs every request here — the gate fetch itself and
 * the checkpoint/voice loads inside `getTts`/`addVoice` — and a short-lived
 * cookie expires under an unchanged JWT while the gate memo keys on the
 * token, so a retry must cover the ENGINE LOAD too (failed loads are evicted
 * from the engine memo, so the fresh cookie reaches a brand-new load, not
 * just a second `synthWav`). Clearing the gate memo makes the pipeline's own
 * first call re-mint; the caller swallows anything still failing.
 */
async function synthWavBlob(
  language: LanguageCode | 'en',
  text: string,
  voice: string,
  isCurrent: () => boolean,
  context: SpeakContext,
): Promise<Blob> {
  try {
    const blob = await speakPipeline(language, text, voice, isCurrent, context)
    if (!isCurrent()) throw STALE_SPEAK
    return blob
  } catch (error) {
    // A cancelled call must not re-mint/retry behind a newer owner's back.
    if (error === STALE_SPEAK || !isCurrent()) throw error
    speechDebugLog('pipeline:retry', { ...context })
    resetTtsSession()
    const retried = await speakPipeline(language, text, voice, isCurrent, context)
    if (!isCurrent()) throw STALE_SPEAK
    return retried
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

/** Attach the debug media listeners; returns an idempotent detach function. */
function attachPlaybackDebug(
  audio: HTMLAudioElement,
  context: SpeakContext,
): () => void {
  if (!speechDebugEnabled()) return () => {}
  const listeners: Array<[string, EventListener]> = []
  try {
    for (const type of ['playing', 'waiting', 'stalled', 'pause', 'ended', 'error']) {
      const listener = () => {
        speechDebugPlayback(`media:${type}`, audio, { ...context })
      }
      audio.addEventListener(type, listener)
      listeners.push([type, listener])
    }
  } catch {
    // Debugging is best-effort.
  }
  let detached = false
  return () => {
    if (detached) return
    detached = true
    for (const [type, listener] of listeners) {
      try {
        audio.removeEventListener(type, listener)
      } catch {
        // Ignore.
      }
    }
  }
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
 *
 * Playback ownership is generation-checked end to end. A call captures a
 * generation after stopping prior playback, rechecks it after every await
 * and immediately before constructing/playing the element, and only then
 * adopts a single owned playback record. stop()/mute/unmount bump the
 * generation, so late synthesis can never start audio. A module-level
 * arbiter makes the newest speak() win across hook instances (chat replay,
 * auto-play, and the voice picker's preview).
 */
export function useSpeech() {
  // Read localStorage through useSyncExternalStore so no server/client branch
  // taints the hydrated HTML: React hydrates with the server snapshot
  // (unmuted) and re-renders with the persisted value afterwards — a localStorage
  // read in a state initializer would instead render a different icon client-
  // side on the first pass (hydration mismatch on the mute button).
  const muted = React.useSyncExternalStore(subscribeMuted, readMutedSnapshot, () => false)
  const [speakingId, setSpeakingId] = React.useState<string | null>(null)
  const generationRef = React.useRef(0)
  const claimRef = React.useRef<ArbiterClaim | null>(null)
  const playbackRef = React.useRef<PlaybackRecord | null>(null)
  const mountedRef = React.useRef(true)

  const releasePlayback = React.useCallback(
    (playback: PlaybackRecord, reason: string) => {
      if (playback.released) return
      playback.released = true
      const wasCurrent = playbackRef.current === playback
      if (wasCurrent) playbackRef.current = null

      // Detach semantic handlers before cleanup: pause()/load() and the URL
      // revocation below must not fire a handler that clears newer playback.
      try {
        playback.audio.onended = null
        playback.audio.onerror = null
      } catch {
        // Ignore.
      }

      speechDebugPlayback('playback:release', playback.audio, {
        reason,
        generation: playback.generation,
        claimId: playback.claim.id,
        wasCurrent,
        liveAudioElements: liveAudioElementCount(),
      })

      try {
        playback.audio.pause()
      } catch {
        // Ignore.
      }
      try {
        playback.audio.removeAttribute('src')
      } catch {
        try {
          playback.audio.src = ''
        } catch {
          // Ignore.
        }
      }
      try {
        playback.audio.load()
      } catch {
        // jsdom/old browsers may not implement load(); cleanup still counts.
      }
      try {
        playback.detachDebugEvents()
      } catch {
        // Ignore.
      }
      try {
        URL.revokeObjectURL(playback.url)
      } catch {
        // Ignore.
      }
      const remaining = adjustLiveAudioElements(-1)
      speechDebugLog('playback:released', {
        reason,
        generation: playback.generation,
        claimId: playback.claim.id,
        liveAudioElements: remaining,
      })

      // Only the generation that owns the UI may clear it. stop() bumps the
      // generation first and clears state itself; a stale element's event
      // must never clear the current playback's speaking id.
      if (wasCurrent && mountedRef.current && generationRef.current === playback.generation) {
        setSpeakingId(null)
      }
    },
    [],
  )

  const releaseClaim = React.useCallback((claim: ArbiterClaim) => {
    if (claimRef.current?.token === claim.token) claimRef.current = null
    releaseArbiter(claim)
  }, [])

  const stop = React.useCallback(() => {
    // Invalidate in-flight synthesis first: every post-await guard compares
    // against this generation, so no late audio can start after stop().
    generationRef.current += 1
    const generation = generationRef.current
    const playback = playbackRef.current
    if (playback) releasePlayback(playback, 'stop')
    const claim = claimRef.current
    claimRef.current = null
    if (claim) releaseArbiter(claim)
    if (mountedRef.current) setSpeakingId(null)
    speechDebugLog('stop', {
      generation,
      claimId: claim?.id ?? null,
      hadPlayback: Boolean(playback),
      liveAudioElements: liveAudioElementCount(),
    })
  }, [releasePlayback])

  const isCurrent = React.useCallback(
    (generation: number, claim: ArbiterClaim) =>
      mountedRef.current &&
      generationRef.current === generation &&
      claimRef.current?.token === claim.token &&
      isArbiterCurrent(claim),
    [],
  )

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

      // Stop first: this invalidates this hook's in-flight work and releases
      // its current element/claim. Then claim the tab-wide owner; that stops
      // any other hook's playback/synthesis (newest speak() wins).
      stop()
      const generation = generationRef.current
      const claim = claimPlayback(stop)
      claimRef.current = claim

      const language = (lang ?? DEFAULT_LANGUAGE) as LanguageCode | 'en'
      const voice =
        options?.voice ?? getVoicePref(lang ?? DEFAULT_LANGUAGE) ?? ttsFor(language).voice
      const context: SpeakContext = {
        messageId: id,
        textLength: text.length,
        language,
        voice,
        generation,
        claimId: claim.id,
      }
      speechDebugLog('speak:start', { ...context, force: Boolean(options?.force) })

      let playback: PlaybackRecord | null = null
      try {
        const blob = await synthWavBlob(
          language,
          text,
          voice,
          () => isCurrent(generation, claim),
          context,
        )
        if (!isCurrent(generation, claim)) {
          speechDebugLog('speak:stale', { ...context, stage: 'post-synthesis' })
          return
        }

        const url = URL.createObjectURL(blob)
        if (!isCurrent(generation, claim)) {
          try {
            URL.revokeObjectURL(url)
          } catch {
            // Ignore.
          }
          speechDebugLog('speak:stale', { ...context, stage: 'post-object-url' })
          return
        }

        // Last guard immediately before constructing the element.
        if (!isCurrent(generation, claim)) {
          try {
            URL.revokeObjectURL(url)
          } catch {
            // Ignore.
          }
          return
        }
        const audio = (() => {
          try {
            return new Audio(url)
          } catch (error) {
            // The URL exists but no element owns it yet.
            try {
              URL.revokeObjectURL(url)
            } catch {
              // Ignore.
            }
            speechDebugLog('audio:construct-error', {
              ...context,
              error: errorName(error),
            })
            throw error
          }
        })()
        if (!isCurrent(generation, claim)) {
          // Never adopted: clean up directly without touching owned state.
          try {
            audio.pause()
          } catch {
            // Ignore.
          }
          try {
            audio.removeAttribute('src')
          } catch {
            // Ignore.
          }
          try {
            audio.load()
          } catch {
            // Ignore.
          }
          try {
            URL.revokeObjectURL(url)
          } catch {
            // Ignore.
          }
          speechDebugLog('speak:stale', { ...context, stage: 'post-audio-construction' })
          return
        }

        const owned: PlaybackRecord = {
          generation,
          claim,
          audio,
          url,
          released: false,
          detachDebugEvents: () => {},
        }
        playback = owned
        owned.detachDebugEvents = attachPlaybackDebug(audio, context)
        playbackRef.current = owned
        const live = adjustLiveAudioElements(1)
        speechDebugPlayback('playback:created', audio, {
          ...context,
          liveAudioElements: live,
        })

        audio.onended = () => {
          const current =
            isCurrent(generation, claim) && playbackRef.current === owned
          speechDebugPlayback('playback:ended', audio, { ...context, current })
          if (current) {
            releasePlayback(owned, 'ended')
            releaseClaim(claim)
          } else {
            // Free the stale element's resources without touching current
            // playback/UI; the identity check inside release prevents it.
            releasePlayback(owned, 'stale-ended')
          }
        }
        audio.onerror = () => {
          const current =
            isCurrent(generation, claim) && playbackRef.current === owned
          speechDebugPlayback('playback:error-event', audio, { ...context, current })
          if (current) {
            releasePlayback(owned, 'error')
            releaseClaim(claim)
          } else {
            releasePlayback(owned, 'stale-error')
          }
        }

        // Guard immediately before play(), after every side effect above.
        if (!isCurrent(generation, claim)) {
          releasePlayback(owned, 'stale-before-play')
          return
        }
        setSpeakingId(id)
        speechDebugPlayback('play:start', audio, {
          ...context,
          userActivation: speechDebugUserActivation(),
        })
        try {
          await audio.play()
          if (!isCurrent(generation, claim) || playbackRef.current !== owned) {
            releasePlayback(owned, 'stale-after-play')
            return
          }
          speechDebugPlayback('play:resolved', audio, { ...context })
        } catch (error) {
          const current =
            isCurrent(generation, claim) && playbackRef.current === owned
          speechDebugPlayback('play:rejected', audio, {
            ...context,
            error: errorName(error),
            current,
          })
          releasePlayback(owned, current ? 'play-rejected' : 'stale-play-rejected')
          if (current) releaseClaim(claim)
        }
      } catch (error) {
        if (error !== STALE_SPEAK) {
          speechDebugLog('speak:error', { ...context, error: errorName(error) })
        }
        if (playback) releasePlayback(playback, 'speak-error')
        if (isCurrent(generation, claim)) {
          releaseClaim(claim)
          if (mountedRef.current) setSpeakingId(null)
        }
      }
    },
    [isCurrent, muted, releaseClaim, releasePlayback, stop],
  )

  const toggleMuted = React.useCallback(() => {
    const next = !readMutedSnapshot()
    window.localStorage.setItem(MUTED_STORAGE_KEY, next ? '1' : '0')
    if (next) stop()
    for (const listener of mutedListeners) listener()
  }, [stop])

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      // Unmount invalidates in-flight synthesis and releases any element /
      // global claim held by this hook instance.
      stop()
    }
  }, [stop])

  return { muted, toggleMuted, speakingId, speak, stop }
}