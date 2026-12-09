import { BACKEND_URL } from '@/lib/backend-url'

// Same-origin streaming proxy for the browser-TTS checkpoint files: the
// phonon-tts client fetches these exact URLs (they are its Cache API keys, so
// they must stay stable) with default-credentials fetches — no Authorization
// header is ever added — which is why the short-lived `voca_tts` cookie set by
// /api/tts-gate rides along. This handler turns the cookie back into the
// Authorization header the backend verifies (GET /tts/assets/<key>), and
// streams the object through both hops with Content-Length intact.
const TTS_COOKIE = 'voca_tts'
const TTS_COOKIE_CLEAR = `${TTS_COOKIE}=; Path=/api/tts-assets; HttpOnly; Secure; SameSite=Lax; Max-Age=0`

function ttsCookie(request: Request): string | null {
  const header = request.headers.get('cookie') ?? ''
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator > -1 && part.slice(0, separator).trim() === TTS_COOKIE) {
      return part.slice(separator + 1).trim() || null
    }
  }
  return null
}

/**
 * GET /api/tts-assets/[...key] — cookie → Bearer → backend → browser.
 *
 * The `voca_tts` cookie carries a short-lived JWT; when the backend rejects it
 * (expired mid-conversation) the response clears the cookie so the retry path
 * (lib/use-speech.ts) re-mints it once. Content-Type and Content-Length pass
 * through both hops (phonon-tts uses the length only for progress); caching is
 * `private` + immutable — the audio cache that matters is the browser's Cache
 * API, keyed by this URL.
 */
export async function GET(request: Request, context: { params: Promise<{ key: string[] }> }) {
  const { key } = await context.params
  const token = ttsCookie(request)
  if (!token) {
    return Response.json(
      { error: 'TTS session missing' },
      { status: 401, headers: { 'Set-Cookie': TTS_COOKIE_CLEAR } },
    )
  }

  const upstream = await fetch(`${BACKEND_URL}/tts/assets/${key.join('/')}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (upstream.status === 401) {
    return Response.json(
      { error: 'TTS session expired' },
      { status: 401, headers: { 'Set-Cookie': TTS_COOKIE_CLEAR } },
    )
  }
  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => '')
    return Response.json(
      { error: `TTS asset failed (${upstream.status})`, detail: detail.slice(0, 300) },
      { status: 502 },
    )
  }

  const headers = new Headers({ 'Cache-Control': 'private, max-age=31536000, immutable' })
  const contentType = upstream.headers.get('content-type')
  const contentLength = upstream.headers.get('content-length')
  if (contentType) headers.set('Content-Type', contentType)
  if (contentLength) headers.set('Content-Length', contentLength)
  return new Response(upstream.body, { headers })
}
