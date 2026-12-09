import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The cookie-gate and asset-proxy routes, called directly (offline): the
// upstream backend fetch (the /tts/assets routes) is stubbed via global fetch.
// The contract under test: the browser's JWT becomes the HttpOnly `voca_tts`
// cookie, and the proxy turns the cookie back into an Authorization header —
// content-type/length passthrough — while clearing the cookie on a 401.
import { GET as proxyGET } from '@/app/api/tts-assets/[...key]/route'
import { POST as gatePOST } from '@/app/api/tts-gate/route'
import { BACKEND_URL } from '@/lib/backend-url'

const COOKIE_ATTRS = 'Path=/api/tts-assets; HttpOnly; Secure; SameSite=Lax; Max-Age=840'
const CLEAR_COOKIE = 'voca_tts=; Path=/api/tts-assets; HttpOnly; Secure; SameSite=Lax; Max-Age=0'

type Upstream = { url: string; headers: Record<string, string> }
const upstreams: Upstream[] = []

function upstreamFetch(status: number, body: string, headers: Record<string, string> = {}) {
  upstreamFetchStatus = status
  upstreamFetchBody = body
  upstreamFetchHeaders = headers
}
let upstreamFetchStatus = 200
let upstreamFetchBody = ''
let upstreamFetchHeaders: Record<string, string> = {}

function stubBackendFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const headers = Object.fromEntries(new Headers(init?.headers).entries())
      upstreams.push({ url: String(input), headers })
      return new Response(upstreamFetchBody, {
        status: upstreamFetchStatus,
        headers: new Headers(upstreamFetchHeaders),
      })
    }),
  )
}

beforeEach(() => {
  upstreams.length = 0
  upstreamFetchStatus = 200
  upstreamFetchBody = ''
  upstreamFetchHeaders = {}
  stubBackendFetch()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('POST /api/tts-gate', () => {
  it('mints the HttpOnly voca_tts cookie from a verified JWT', async () => {
    upstreamFetch(200, '{"ok": true}')

    const response = await gatePOST(gateRequest('Bearer tok-abc'))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(response.headers.get('set-cookie')).toBe(`voca_tts=tok-abc; ${COOKIE_ATTRS}`)
    expect(upstreams[0]).toMatchObject({
      url: `${BACKEND_URL}/tts/assets/verify`,
      headers: { authorization: 'Bearer tok-abc' },
    })
  })

  it('refuses (and clears) without an Authorization header', async () => {
    upstreamFetch(401, '{}') // must not be reached

    const response = await gatePOST(gateRequest(null))

    expect(response.status).toBe(401)
    expect(response.headers.get('set-cookie')).toBe(CLEAR_COOKIE)
    expect(upstreams).toHaveLength(0)
  })

  it('refuses (and clears) when the backend rejects the token', async () => {
    upstreamFetch(401, '{"detail":"Authentication failed"}')

    const response = await gatePOST(gateRequest('Bearer tok-expired'))

    expect(response.status).toBe(401)
    expect(response.headers.get('set-cookie')).toBe(CLEAR_COOKIE)
  })
})

function gateRequest(authorization: string | null): Request {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (authorization) headers.set('authorization', authorization)
  return new Request('http://localhost:3000/api/tts-gate', { method: 'POST', headers })
}

function proxyRequest(key: string[], cookie?: string): { request: Request; context: never } {
  const headers = new Headers()
  if (cookie) headers.set('cookie', cookie)
  return {
    request: new Request(`http://localhost:3000/api/tts-assets/${key.join('/')}`, { headers }),
    context: { params: Promise.resolve({ key }) } as never,
  }
}

describe('GET /api/tts-assets/[...key]', () => {
  it('proxies the cookie as a Bearer header and streams with passthrough headers', async () => {
    upstreamFetch(200, 'FAKE_BYTES', {
      'content-type': 'application/octet-stream',
      'content-length': '10',
    })

    const { request, context } = proxyRequest(
      ['phonon-40m-multilingual', 'model.q8.gguf'],
      'voca_tts=tok-abc',
    )
    const response = await proxyGET(request, context)
    const body = await response.text()

    expect(response.status).toBe(200)
    expect(body).toBe('FAKE_BYTES')
    expect(upstreams[0]).toMatchObject({
      url: `${BACKEND_URL}/tts/assets/phonon-40m-multilingual/model.q8.gguf`,
      headers: { authorization: 'Bearer tok-abc' },
    })
    expect(response.headers.get('content-type')).toBe('application/octet-stream')
    expect(response.headers.get('content-length')).toBe('10')
    // Browser-local immutable caching; the phonon-tts Cache API does the real work.
    expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
  })

  it('is 401 (and clears the cookie) without a cookie', async () => {
    upstreamFetch(200, 'FAKE_BYTES', {}) // must not be reached

    const { request, context } = proxyRequest(['phonon-40m-multilingual', 'config.json'])
    const response = await proxyGET(request, context)

    expect(response.status).toBe(401)
    expect(response.headers.get('set-cookie')).toBe(CLEAR_COOKIE)
    expect(upstreams).toHaveLength(0)
  })

  it('clears the cookie and returns 401 when the backend rejects the token', async () => {
    upstreamFetch(401, '{"detail":"Authentication failed"}')

    const { request, context } = proxyRequest(
      ['phonon-40m-multilingual', 'tokenizer.json'],
      'voca_tts=tok-stale',
    )
    const response = await proxyGET(request, context)

    expect(response.status).toBe(401)
    expect(response.headers.get('set-cookie')).toBe(CLEAR_COOKIE)
  })
})
