// Target (learning) languages Voca can tutor. The interface stays English;
// per-language names and TTS config live here, mirroring the backend's
// `services/languages.py`. The codes list is DB-canonical: the
// `public.language_code` domain in supabase/migrations/ defines it, and a
// drift-guard test (tests/languages.test.ts) asserts this map matches that
// domain. Adding a language = one ALTER DOMAIN migration + entries here and
// in the backend map.

export type LanguageCode = 'es' | 'fr'

export const SUPPORTED_LANGUAGES: { code: LanguageCode; name: string }[] = [
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
]

// Shown disabled in pickers until they are actually supported.
export const UPCOMING_LANGUAGES = ['German', 'Italian', 'Portuguese']

export const DEFAULT_LANGUAGE: LanguageCode = 'es'

export function languageName(code?: string | null): string {
  return SUPPORTED_LANGUAGES.find((l) => l.code === code)?.name ?? 'Spanish'
}

type TtsConfig = { model: string; voice: string }

const TTS_BY_LANGUAGE: Record<LanguageCode, TtsConfig> = {
  // One multilingual Ollama speech model serves every language (PCM WAV via
  // /v1/audio/speech). The API has no language flag — the model reads the
  // text and the voice supplies the speaker; a voice that does not speak the
  // text's language produces broken pronunciation, so each language pins a
  // native voice (catalog: `ollama show phonon:40m-multilingual`). Env
  // overrides (TTS_MODEL_<CODE> / TTS_VOICE_<CODE>) only matter inside the
  // TTS proxy route (server side).
  es: {
    model: process.env.TTS_MODEL_ES ?? 'phonon:40m-multilingual',
    voice: process.env.TTS_VOICE_ES ?? 'Alicia',
  },
  fr: {
    model: process.env.TTS_MODEL_FR ?? 'phonon:40m-multilingual',
    voice: process.env.TTS_VOICE_FR ?? 'Coralie',
  },
}

export function ttsFor(code?: string | null): TtsConfig {
  return (code !== null && TTS_BY_LANGUAGE[code as LanguageCode]) || TTS_BY_LANGUAGE.es
}
