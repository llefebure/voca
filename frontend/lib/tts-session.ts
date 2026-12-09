'use client'

import { supabase } from '@/lib/supabase'

// The speech assets are served by the Next /api/tts-assets proxy, which
// authorizes via the HttpOnly `voca_tts` cookie. There is no cookie session
// in this app — the browser holds the Neon Auth JWT — so this gate module
// POSTs the token to /api/tts-gate once per token value: the route verifies
// it through the backend and sets the short-lived (15-min JWT) cookie. The
// neon-js client refreshes the token on its own, so a refreshed token
// re-gates and the cookie self-renews.

let gatedToken: string | null = null

/**
 * Clear the gate memo: the caller saw a 401 from /api/tts-assets and wants
 * the cookie re-minted even though the JWT is unchanged.
 */
export function resetTtsSession(): void {
  gatedToken = null
}

/**
 * Make sure `voca_tts` rides along: exchanges the current session token for
 * the cookie. Returns true when the gate is expected to be set; false when
 * there is no session (or the gate refused) — callers proceed anyway, the
 * proxy will answer 401 loudly in the console.
 */
export async function ensureTtsSession(): Promise<boolean> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) return false
  if (token === gatedToken) return true
  const response = await fetch('/api/tts-gate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!response.ok) {
    gatedToken = null
    return false
  }
  gatedToken = token
  return true
}
