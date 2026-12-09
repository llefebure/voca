import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The gate memo is real module state: each test gets a fresh module registry
// (resetModules + dynamic import below); the mock and capture are hoisted and
// shared across the resets.
const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
}))

vi.mock('@/lib/supabase', () => ({
  supabase: { auth: { getSession: mocks.getSession } },
}))

const TOKEN_1 = 'token-1'
const TOKEN_2 = 'token-2'

function withSession(token: string | null) {
  mocks.getSession.mockResolvedValue({
    data: { session: token ? { access_token: token } : null },
    error: null,
  })
}

const gateCalls: Array<{ url: string; headers: Record<string, string> }> = []
let gateStatus = 200
beforeEach(() => {
  vi.resetModules()
  withSession(TOKEN_1)
  gateCalls.length = 0
  gateStatus = 200
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const headers = Object.fromEntries(
        new Headers((init?.headers as HeadersInit | undefined) ?? {}).entries(),
      )
      gateCalls.push({ url: String(input), headers })
      return new Response('{"ok":true}', { status: gateStatus })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function freshLib(): Promise<typeof import('@/lib/tts-session')> {
  return import('@/lib/tts-session')
}

describe('ensureTtsSession', () => {
  it('POSTs the session token to the gate as a Bearer header, then returns true', async () => {
    const { ensureTtsSession } = await freshLib()
    await expect(ensureTtsSession()).resolves.toBe(true)

    expect(gateCalls).toEqual([
      {
        url: '/api/tts-gate',
        headers: { authorization: `Bearer ${TOKEN_1}` },
      },
    ])
  })

  it('memoizes per token: the same token does not re-POST', async () => {
    const { ensureTtsSession } = await freshLib()
    await ensureTtsSession()
    await ensureTtsSession()

    expect(gateCalls).toHaveLength(1)
  })

  it('re-gates automatically when neon-js hands over a refreshed token', async () => {
    const { ensureTtsSession } = await freshLib()
    await ensureTtsSession()
    withSession(TOKEN_2)
    await ensureTtsSession()

    expect(gateCalls).toHaveLength(2)
    expect(gateCalls[1].headers.authorization).toBe(`Bearer ${TOKEN_2}`)
  })

  it('regates the same token after resetTtsSession (the stale-cookie retry path)', async () => {
    const { ensureTtsSession, resetTtsSession } = await freshLib()
    await ensureTtsSession()
    resetTtsSession()
    await ensureTtsSession()

    expect(gateCalls).toHaveLength(2)
  })

  it('returns false without POSTing when there is no session', async () => {
    const { ensureTtsSession } = await freshLib()
    withSession(null)
    await expect(ensureTtsSession()).resolves.toBe(false)

    expect(gateCalls).toHaveLength(0)
  })

  it('does not memoize a failed gate: the next call POSTs again', async () => {
    const { ensureTtsSession } = await freshLib()
    gateStatus = 500
    await expect(ensureTtsSession()).resolves.toBe(false)
    gateStatus = 200
    await expect(ensureTtsSession()).resolves.toBe(true)

    expect(gateCalls).toHaveLength(2)
  })
})
