import { OLLAMA_URL } from '@/lib/api'
import { DEFAULT_LANGUAGE, ttsFor, voicesFor } from '@/lib/languages'

/**
 * Proxies speech synthesis to the local Ollama server so the browser never
 * talks to Ollama directly (avoids CORS and keeps URLs server-side).
 *
 * POST { text, lang?, voice? } -> audio/wav (24 kHz PCM). The model resolves
 * per target language in lib/languages.ts; the voice is the user's per-
 * language pick (lib/voice-pref.ts), validated against that language's voice
 * catalog — unknown or missing names fall back to the language's default.
 */
export async function POST(request: Request) {
  const { text, lang, voice } = (await request.json()) as {
    text?: string
    lang?: string
    voice?: string
  }

  if (!text || !text.trim()) {
    return Response.json({ error: 'text is required' }, { status: 400 })
  }

  const language = lang ?? DEFAULT_LANGUAGE
  const { model, voice: defaultVoice } = ttsFor(language)
  const resolvedVoice =
    voice !== undefined && voicesFor(language).includes(voice) ? voice : defaultVoice

  const upstream = await fetch(`${OLLAMA_URL}/v1/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, voice: resolvedVoice, input: text }),
  })

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => '')
    return Response.json(
      { error: `TTS failed (${upstream.status})`, detail: detail.slice(0, 300) },
      { status: 502 },
    )
  }

  return new Response(upstream.body, {
    headers: {
      'Content-Type': 'audio/wav',
      'Cache-Control': 'no-store',
    },
  })
}
