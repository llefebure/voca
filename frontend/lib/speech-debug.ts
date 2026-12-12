'use client'

/**
 * Opt-in TTS playback diagnostics for issue #45.
 *
 * Off unless `localStorage['voca-tts-debug'] === '1'`; all browser API access
 * is guarded so enabling this never changes playback behavior and the module
 * is safe in SSR/jsdom. Logs go to `console.debug` under `[voca-tts]` and
 * deliberately never include message text (ids and lengths only).
 *
 * The evidence this collects is for the AirPods/Bluetooth investigation:
 * generation/arbiter lifecycle, synthesis timing, the phonon inference
 * backend (device/deviceReason/threads), play() outcomes, media events with
 * currentTime/readyState/sinkId, user activation, live-element accounting,
 * and audio-output device snapshots. A sink/device change is evidence about
 * the Chromium/OS route, not something the app controls.
 */

export const SPEECH_DEBUG_STORAGE_KEY = 'voca-tts-debug'

type DebugDetails = Record<string, unknown>

let liveAudioElements = 0
let deviceListenerInstalled = false
let deviceListenerTarget: EventTarget | null = null
let deviceListener: (() => void) | null = null
const moduleStartedAt = monotonicNow()

function monotonicNow(): number {
  try {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now()
    }
  } catch {
    // Fall through to wall clock.
  }
  return Date.now()
}

function roundMs(value: number): number {
  return Math.round(value * 10) / 10
}

/** Monotonic milliseconds for duration measurements (logs use the same clock). */
export function speechDebugNow(): number {
  return monotonicNow()
}

/** True only for the explicit opt-in value; storage failures stay off. */
export function speechDebugEnabled(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      window.localStorage?.getItem(SPEECH_DEBUG_STORAGE_KEY) === '1'
    )
  } catch {
    return false
  }
}

function errorName(error: unknown): string {
  try {
    if (error instanceof Error) return error.name || 'Error'
    if (typeof error === 'object' && error !== null && 'name' in error) {
      return String((error as { name: unknown }).name)
    }
  } catch {
    // Ignore cross-realm/hostile errors.
  }
  return 'UnknownError'
}

function mediaDevices(): MediaDevices | null {
  try {
    if (typeof navigator === 'undefined') return null
    return navigator.mediaDevices ?? null
  } catch {
    return null
  }
}

/** Guarded audio-output snapshot; labels are commonly empty without permission. */
export async function speechDebugOutputDevices(reason: string): Promise<void> {
  if (!speechDebugEnabled()) return
  try {
    const devices = mediaDevices()
    if (!devices || typeof devices.enumerateDevices !== 'function') {
      speechDebugLog('devices:unavailable', { reason })
      return
    }
    const all = await devices.enumerateDevices()
    if (!speechDebugEnabled()) return
    const audioOutputs = all
      .filter((device) => device.kind === 'audiooutput')
      .map((device) => ({
        deviceId: device.deviceId,
        groupId: device.groupId,
        label: device.label,
      }))
    speechDebugLog('devices', {
      reason,
      audioOutputCount: audioOutputs.length,
      audioOutputs,
    })
  } catch (error) {
    speechDebugLog('devices:error', { reason, error: errorName(error) })
  }
}

function ensureDeviceEvidence(): void {
  if (deviceListenerInstalled) return
  deviceListenerInstalled = true
  const devices = mediaDevices()
  if (!devices) return
  try {
    if (typeof devices.addEventListener === 'function') {
      deviceListener = () => {
        void speechDebugOutputDevices('devicechange')
      }
      deviceListenerTarget = devices
      devices.addEventListener('devicechange', deviceListener)
    }
  } catch {
    // Device events are evidence only; never let them affect playback.
  }
  void speechDebugOutputDevices('debug-enabled')
}

/**
 * The one logging sink. Callers pass ids/lengths and timing only — never the
 * synthesized text. `t` is monotonic (performance.now when available).
 */
export function speechDebugLog(event: string, details: DebugDetails = {}): void {
  if (!speechDebugEnabled()) return
  try {
    ensureDeviceEvidence()
    if (typeof console === 'undefined' || typeof console.debug !== 'function') return
    const now = monotonicNow()
    console.debug('[voca-tts]', {
      event,
      t: roundMs(now),
      elapsedMs: roundMs(now - moduleStartedAt),
      ...details,
    })
  } catch {
    // Diagnostics must never break speech.
  }
}

/** Guarded `navigator.userActivation` evidence (autoplay-policy context). */
export function speechDebugUserActivation(): DebugDetails {
  try {
    if (typeof navigator === 'undefined') return { supported: false }
    const activation = (
      navigator as Navigator & {
        userActivation?: { isActive?: boolean; hasBeenActive?: boolean }
      }
    ).userActivation
    if (!activation) return { supported: false }
    return {
      supported: true,
      isActive: Boolean(activation.isActive),
      hasBeenActive: Boolean(activation.hasBeenActive),
    }
  } catch {
    return { supported: false }
  }
}

/**
 * Current media-element evidence. `sinkId` is read only when the browser
 * exposes it; absent APIs are simply omitted rather than treated as "default".
 */
export function speechDebugMediaSnapshot(audio: HTMLAudioElement | null | undefined): DebugDetails {
  if (!audio) return {}
  const snapshot: DebugDetails = {}
  try {
    snapshot.currentTime = audio.currentTime
  } catch {
    // Detached/cross-realm element.
  }
  try {
    snapshot.readyState = audio.readyState
  } catch {
    // Ignore.
  }
  try {
    snapshot.paused = audio.paused
  } catch {
    // Ignore.
  }
  try {
    snapshot.volume = audio.volume
  } catch {
    // Ignore.
  }
  try {
    snapshot.muted = audio.muted
  } catch {
    // Ignore.
  }
  try {
    if ('sinkId' in audio) {
      snapshot.sinkId = (audio as HTMLAudioElement & { sinkId?: unknown }).sinkId
    }
  } catch {
    // sinkId is optional and permission-gated in some browsers.
  }
  return snapshot
}

/** Media event + element snapshot in one line. */
export function speechDebugPlayback(
  event: string,
  audio: HTMLAudioElement | null | undefined,
  details: DebugDetails = {},
): void {
  if (!speechDebugEnabled()) return
  speechDebugLog(event, { ...details, ...speechDebugMediaSnapshot(audio) })
}

/** Inference-backend evidence from the phonon-tts instance (not the speaker). */
export function speechDebugEngine(tts: unknown): DebugDetails {
  const info: DebugDetails = {}
  if (!tts || typeof tts !== 'object') return info
  const record = tts as Record<string, unknown>
  for (const key of ['device', 'deviceReason', 'threads', 'threadsReason'] as const) {
    try {
      const value = record[key]
      if (typeof value === 'string' || typeof value === 'number') info[key] = value
    } catch {
      // Getters are not expected to throw, but diagnostics stay safe.
    }
  }
  return info
}

/** Live-element accounting used to prove overlap/cleanup in tests and logs. */
export function adjustLiveAudioElements(delta: number): number {
  liveAudioElements = Math.max(0, liveAudioElements + delta)
  return liveAudioElements
}

export function liveAudioElementCount(): number {
  return liveAudioElements
}

/**
 * Test-only reset. Kept exported so suites can isolate the module-level
 * listener/counter without touching playback code.
 */
export function resetSpeechDebugForTests(): void {
  liveAudioElements = 0
  try {
    if (deviceListenerTarget && deviceListener) {
      deviceListenerTarget.removeEventListener('devicechange', deviceListener)
    }
  } catch {
    // Ignore.
  }
  deviceListenerInstalled = false
  deviceListenerTarget = null
  deviceListener = null
}