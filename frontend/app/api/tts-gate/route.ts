import { BACKEND_URL } from '@/lib/backend-url'

// The same-origin cookie authorizing /api/tts-assets requests. It carries the
// Neon Auth access token just long enough to serve the checkpoint files: the
// JWT itself lives 15 minutes and Max-Age=840 keeps the cookie inside that.
// The backend verifies the token with its existing verifier (voca.services.auth
// via /tts/assets/verify) — the Next app holds no secret material and no JWKS
// of its own (owner decision D1, issue #34).
const TTS_COOKIE = 'voca_tts'
const TTS_COOKIE_ATTRS = 'Path=/api/tts-assets; HttpOnly; Secure; SameSite=Lax; Max-Age=840'
const TTS_COOKIE_CLEAR = `${TTS_COOKIE}=; Path=/api/tts-assets; HttpOnly; Secure; SameSite=Lax; Max-Age=0`

function refused(): Response {
  return Response.json(
    { error: 'TTS gate refused' },
    { status: 401, headers: { 'Set-Cookie': TTS_COOKIE_CLEAR } },
  )
}

/**
 * POST /api/tts-gate — the browser speech session minter (called from
 * lib/tts-session.ts). Verifies the browser's Neon Auth JWT through the
 * backend's existing verifier and sets the same-origin HttpOnly cookie the
 * /api/tts-assets proxy then turns back into an Authorization header. A
 * refusal (no token, or the backend rejecting it) clears the cookie.
 */
export async function POST(request: Request) {
  const authorization = request.headers.get('authorization')
  const token = authorization?.replace(/^Bearer\s+/i, '').trim()
  if (!token) return refused()

  const upstream = await fetch(`${BACKEND_URL}/tts/assets/verify`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!upstream.ok) return refused()

  return Response.json(
    { ok: true },
    { headers: { 'Set-Cookie': `${TTS_COOKIE}=${token}; ${TTS_COOKIE_ATTRS}` } },
  )
}
