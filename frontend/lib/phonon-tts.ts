'use client'

import { ttsFor, type LanguageCode } from '@/lib/languages'
import { VOICE_URL_BASE, VOICE_FILE_IDS } from '@/lib/voice-file-ids'

// The phonon-tts package types only — the module itself is imported
// dynamically inside getTts, so no server bundle ever pulls the wasm/worker
// in (this lib is only ever imported by client code).
import type { PhononTTS } from 'phonon-tts'

// Same-origin (cookie-gated) proxy routes: these exact strings are the
// phonon-tts Cache API keys, so they are constants — never parameterize them
// by origin or token.
const ASSET_BASE = '/api/tts-assets'
const CHECKPOINT_BASE = `${ASSET_BASE}/phonon-40m-multilingual`

// One instance per language, held until unload: loading the 40m-multilingual
// checkpoint (75 MB first time) is not a per-sentence cost. A load failure
// evicts its promise so a later speak retry can try again.
const instances = new Map<string, Promise<PhononTTS>>()

/**
 * The per-language browser speech engine (phonon-tts): weights/config/
 * tokenizer stream through the cookie-gated proxy, the default voice is the
 * public Hugging Face resolve file. Callers add further picker voices lazily
 * via `tts.addVoice(name, voiceUrl(name))`.
 */
export async function getTts(lang: LanguageCode | 'en'): Promise<PhononTTS> {
  const cached = instances.get(lang)
  if (cached) return cached
  const created = (async () => {
    const { PhononTTS } = await import('phonon-tts')
    const { voice: defaultVoice } = ttsFor(lang)
    return PhononTTS.load({
      lang,
      quant: 'q8',
      device: 'auto',
      threads: 'auto',
      model: {
        config: `${CHECKPOINT_BASE}/config.json`,
        tokenizer: `${CHECKPOINT_BASE}/tokenizer.json`,
        weights: { q8: `${CHECKPOINT_BASE}/model.q8.gguf` },
        voices: { [defaultVoice]: voiceUrl(defaultVoice) },
        defaultVoice,
      },
    })
  })()
  instances.set(lang, created)
  created.catch(() => {
    instances.delete(lang)
  })
  return created
}

/** The stable Hugging Face resolve URL for one picker voice (Cache API key). */
export function voiceUrl(name: string): string {
  const id = VOICE_FILE_IDS[name]
  if (!id) throw new Error(`Unknown TTS voice: ${name}`)
  return `${VOICE_URL_BASE}/voices/${id}.safetensors`
}
