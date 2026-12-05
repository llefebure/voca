import { afterEach, describe, expect, it, vi } from 'vitest'

// The TTS proxy resolves the model per language and validates the user's voice
// pick against that language's catalog before forwarding to Ollama. These
// tests call the route handler directly with a stubbed global fetch (offline —
// no Ollama, no Next server).
import { POST } from '@/app/api/tts/route'

type SpeechBody = { model: string; voice: string; input: string }

function makeRequest(body: unknown): Request {
  return new Request('http://localhost:3000/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** Stub fetch: capture forwarded requests, reply with a tiny "wav". */
const forwarded: Array<{ url: string; body: SpeechBody }> = []
function stubFetch(ok = true) {
  forwarded.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      forwarded.push({
        url: String(url),
        body: JSON.parse(String(init?.body)) as SpeechBody,
      })
      if (!ok) return new Response('model exploded', { status: 500 })
      return new Response('FAKE_WAV', { status: 200 })
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('POST /api/tts', () => {
  it('resolves the per-language model and default voice', async () => {
    stubFetch()

    const response = await POST(makeRequest({ text: 'hola', lang: 'es' }))
    const frResponse = await POST(makeRequest({ text: 'bonjour', lang: 'fr' }))

    expect(response.status).toBe(200)
    expect(frResponse.status).toBe(200)
    expect(forwarded[0]).toMatchObject({
      url: 'http://localhost:11434/v1/audio/speech',
      body: { model: 'phonon:40m-multilingual', voice: 'Alicia', input: 'hola' },
    })
    expect(forwarded[1].body).toMatchObject({ model: 'phonon:40m-multilingual', voice: 'Coralie' })
  })

  it('passes a valid voice pick through', async () => {
    stubFetch()

    const response = await POST(makeRequest({ text: 'bonjour', lang: 'fr', voice: 'Hélène' }))

    expect(response.status).toBe(200)
    expect(forwarded[0].body).toMatchObject({ voice: 'Hélène' })
  })

  it('falls back to the default voice for unknown/missing picks', async () => {
    stubFetch()

    // A voice outside the French catalog (e.g. an English one) must not reach
    // Ollama — mismatched voice/text garbles pronunciation.
    await POST(makeRequest({ text: 'bonjour', lang: 'fr', voice: 'Easton' }))
    await POST(makeRequest({ text: 'hola' })) // no lang, no voice

    expect(forwarded[0].body.voice).toBe('Coralie')
    expect(forwarded[1].body).toMatchObject({
      model: 'phonon:40m-multilingual',
      voice: 'Alicia',
      input: 'hola',
    })
  })

  it('rejects empty text without calling Ollama', async () => {
    stubFetch()

    const response = await POST(makeRequest({ text: '   ' }))

    expect(response.status).toBe(400)
    expect(forwarded).toHaveLength(0)
  })

  it('surfaces upstream failures as a 502', async () => {
    stubFetch(false)

    const response = await POST(makeRequest({ text: 'hola' }))

    expect(response.status).toBe(502)
    expect(((await response.json()) as { error: string }).error).toContain('TTS failed')
  })
})
