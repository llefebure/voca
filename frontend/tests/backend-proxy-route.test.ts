import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The same-origin `/api/backend/*` bridge to the private FastAPI service. The
// backend fetch is stubbed: the contract under test is the allowlist, the
// Authorization/query/body forwarding, and the 502 on an unreachable backend.
import { GET, POST } from '@/app/api/backend/[...path]/route'
import { BACKEND_URL } from '@/lib/backend-url'

type Upstream = { url: string; method: string; headers: Record<string, string>; body?: string }

const upstreams: Upstream[] = []
let upstreamStatus = 200
let upstreamBody = '{"ok":true}'
let upstreamContentType = 'application/json'
let failFetch = false

function stubBackendFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      if (failFetch) throw new TypeError('fetch failed')
      upstreams.push({
        url: String(input),
        method: String(init?.method ?? 'GET'),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: typeof init?.body === 'string' ? init.body : undefined,
      })
      return new Response(upstreamBody, {
        status: upstreamStatus,
        headers: new Headers({ 'content-type': upstreamContentType }),
      })
    }),
  )
}

function request(path: string, init: RequestInit = {}): Request {
  return new Request(`http://localhost:3000/api/backend/${path}`, init)
}

function context(path: string[]): { params: Promise<{ path: string[] }> } {
  return { params: Promise.resolve({ path }) }
}

beforeEach(() => {
  upstreams.length = 0
  upstreamStatus = 200
  upstreamBody = '{"ok":true}'
  upstreamContentType = 'application/json'
  failFetch = false
  stubBackendFetch()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('/api/backend proxy', () => {
  it('forwards GET with the query string and bearer token', async () => {
    const response = await GET(
      request('sessions?language=es&limit=50', {
        headers: { authorization: 'Bearer tok-abc' },
      }),
      context(['sessions']),
    )

    expect(response.status).toBe(200)
    expect(upstreams[0]).toMatchObject({
      url: `${BACKEND_URL}/sessions?language=es&limit=50`,
      method: 'GET',
      headers: { authorization: 'Bearer tok-abc' },
    })
    expect(upstreams[0]?.body).toBeUndefined()
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('forwards POST bodies and content type', async () => {
    const response = await POST(
      request('sessions/end', {
        method: 'POST',
        headers: { authorization: 'Bearer tok-abc', 'content-type': 'application/json' },
        body: JSON.stringify({ session_id: 'sess-1' }),
      }),
      context(['sessions', 'end']),
    )

    expect(response.status).toBe(200)
    expect(upstreams[0]).toMatchObject({
      url: `${BACKEND_URL}/sessions/end`,
      method: 'POST',
      headers: { authorization: 'Bearer tok-abc', 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: 'sess-1' }),
    })
  })

  it('returns the backend status and content type', async () => {
    upstreamStatus = 409
    upstreamBody = '{"detail":"Session has already ended"}'

    const response = await POST(
      request('sessions/end', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"session_id":"sess-1"}',
      }),
      context(['sessions', 'end']),
    )

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ detail: 'Session has already ended' })
    expect(response.headers.get('content-type')).toBe('application/json')
  })

  it('refuses paths outside the allowlist without calling the backend', async () => {
    const response = await GET(request('health'), context(['health']))

    expect(response.status).toBe(404)
    expect(upstreams).toHaveLength(0)
  })

  it('refuses methods outside the allowlist', async () => {
    const response = await POST(request('sessions', { method: 'POST' }), context(['sessions']))

    expect(response.status).toBe(404)
    expect(upstreams).toHaveLength(0)
  })

  it('refuses inherited object-property paths without calling the backend', async () => {
    for (const path of ['constructor', 'toString', '__proto__']) {
      const response = await GET(request(path), context([path]))

      expect(response.status).toBe(404)
    }
    expect(upstreams).toHaveLength(0)
  })

  it('answers 502 when the backend is unreachable', async () => {
    failFetch = true

    const response = await GET(request('sessions'), context(['sessions']))

    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: 'Backend unavailable' })
  })
})
