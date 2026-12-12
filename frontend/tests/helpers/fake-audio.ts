import { vi } from 'vitest'

/** Minimal deferred for caller-controlled play()/synthesis promises. */
export function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export type FakePlayMode = 'resolve' | 'reject' | 'manual'

type Listener = (event: Event) => void

function notAllowedError(): Error {
  const error = new Error('play() failed because the user agent blocked it')
  error.name = 'NotAllowedError'
  return error
}

/**
 * Controllable HTMLAudioElement stand-in for the speech lifecycle tests.
 * Records every instance, gives callers control over play() resolution, and
 * exposes manual ended/error emission. The hook only needs the media surface
 * below (src, handlers, play/pause/load, currentTime/readyState/etc.).
 */
export class FakeAudio {
  static instances: FakeAudio[] = []
  static playMode: FakePlayMode = 'resolve'
  static playError: () => unknown = notAllowedError
  static onCreate: ((audio: FakeAudio) => void) | null = null

  src: string
  paused = true
  currentTime = 0
  readyState = 0
  volume = 1
  muted = false
  sinkId = 'default'
  onended: ((event: Event) => void) | null = null
  onerror: ((event: Event) => void) | null = null

  private listeners = new Map<string, Set<Listener>>()
  private playDeferred: ReturnType<typeof deferred<void>> | null = null

  constructor(src?: string) {
    this.src = src ?? ''
    FakeAudio.instances.push(this)
    FakeAudio.onCreate?.(this)
  }

  play = vi.fn((): Promise<void> => {
    if (FakeAudio.playMode === 'resolve') {
      this.paused = false
      this.readyState = 4
      return Promise.resolve()
    }
    if (FakeAudio.playMode === 'reject') {
      return Promise.reject(FakeAudio.playError())
    }
    this.playDeferred = deferred<void>()
    return this.playDeferred.promise
  })

  pause = vi.fn(() => {
    const wasPaused = this.paused
    this.paused = true
    if (!wasPaused) this.emit('pause')
  })

  load = vi.fn(() => {
    this.paused = true
    this.readyState = 0
  })

  removeAttribute = vi.fn((name: string) => {
    if (name === 'src') this.src = ''
  })

  addEventListener = vi.fn((type: string, listener: Listener) => {
    const set = this.listeners.get(type) ?? new Set<Listener>()
    set.add(listener)
    this.listeners.set(type, set)
  })

  removeEventListener = vi.fn((type: string, listener: Listener) => {
    this.listeners.get(type)?.delete(listener)
  })

  /** Resolve a manually controlled play() successfully. */
  resolvePlay() {
    this.paused = false
    this.readyState = 4
    this.playDeferred?.resolve()
  }

  /** Reject a manually controlled play(). */
  rejectPlay(error: unknown = FakeAudio.playError()) {
    this.playDeferred?.reject(error)
  }

  /** Fire the browser's ended event (and the semantic onended handler). */
  emitEnded() {
    this.paused = true
    this.emit('ended')
  }

  /** Fire the browser's error event (and the semantic onerror handler). */
  emitError() {
    this.emit('error')
  }

  emit(type: string) {
    const event = new Event(type)
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event)
    if (type === 'ended') this.onended?.(event)
    if (type === 'error') this.onerror?.(event)
  }
}

export type FakeAudioHarness = {
  createObjectURL: ReturnType<typeof vi.fn>
  revokeObjectURL: ReturnType<typeof vi.fn>
  restore: () => void
}

/**
 * Install the fake element + deterministic blob URL functions. Returns spies
 * and an idempotent restore; call from beforeEach/afterEach in speech suites.
 */
export function installFakeAudio(): FakeAudioHarness {
  FakeAudio.instances = []
  FakeAudio.playMode = 'resolve'
  FakeAudio.playError = notAllowedError
  FakeAudio.onCreate = null

  let urlCounter = 0
  const createObjectURL = vi.fn(() => `blob:fake-${++urlCounter}`)
  const revokeObjectURL = vi.fn()

  const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
  const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: createObjectURL,
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: revokeObjectURL,
  })

  const previousAudio = globalThis.Audio
  ;(globalThis as { Audio: typeof Audio }).Audio = FakeAudio as unknown as typeof Audio

  let restored = false
  return {
    createObjectURL,
    revokeObjectURL,
    restore: () => {
      if (restored) return
      restored = true
      ;(globalThis as { Audio: typeof Audio }).Audio = previousAudio
      if (createDescriptor) Object.defineProperty(URL, 'createObjectURL', createDescriptor)
      else delete (URL as unknown as Record<string, unknown>).createObjectURL
      if (revokeDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor)
      else delete (URL as unknown as Record<string, unknown>).revokeObjectURL
      FakeAudio.instances = []
      FakeAudio.onCreate = null
    },
  }
}