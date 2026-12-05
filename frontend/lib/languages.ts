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

// 'en' is a speech-only entry: the interface (and the onboarding chat) is
// English regardless of the language being learned, so its spoken reply needs
// an English voice. It is not a supported learning language — the voice picker
// is per target language and ignores it.
type TtsLanguage = LanguageCode | 'en'

const TTS_BY_LANGUAGE: Record<TtsLanguage, TtsConfig> = {
  // One multilingual Ollama speech model serves every language (PCM WAV via
  // /v1/audio/speech). The API has no language flag — the model reads the
  // text and the voice supplies the speaker; a voice that does not speak the
  // text's language produces broken pronunciation, so each language pins a
  // native voice (catalog: `ollama show phonon:40m-multilingual`). Env
  // overrides (TTS_MODEL_<CODE> / TTS_VOICE_<CODE>) only matter inside the
  // TTS proxy route (server side).
  en: {
    model: process.env.TTS_MODEL_EN ?? 'phonon:40m-multilingual',
    voice: process.env.TTS_VOICE_EN ?? 'Zoey',
  },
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
  return (code !== null && TTS_BY_LANGUAGE[code as TtsLanguage]) || TTS_BY_LANGUAGE.es
}

// Native voices the speech model offers per language (from the phonon voice
// catalogs: `ollama show phonon:40m-es` / `phonon:40m-fr` — every name is also
// in the multilingual model's list; Ollama 400s any unknown voice). The user
// picks one per language in the chat page's voice dropdown; the pick lives in
// localStorage (lib/voice-pref.ts).
export const VOICES_BY_LANGUAGE: Record<LanguageCode, string[]> = {
  es: [
    'Alba', 'Aldo', 'Alicia', 'Azucena', 'Borja', 'Candela', 'Celia', 'Danae',
    'Guillermo', 'Iker', 'Izan', 'Jimena', 'Lalo', 'Leonel', 'Lucía-Sol',
    'Marcos', 'Nerea', 'Nico', 'Noa', 'Nuno', 'Rebeca', 'Regina', 'Ulises',
    'Ximena', 'Yael',
  ],
  fr: [
    'Arnaud', 'Augustin', 'Baptiste', 'Coralie', 'Hélène', 'Jules', 'Lilou',
    'Lucien', 'Marius', 'Maëlys', 'Ninon', 'Noémie', 'Orianne', 'Solène',
    'Tiphaine',
  ],
}

export function voicesFor(code?: string | null): string[] {
  return (code !== null && VOICES_BY_LANGUAGE[code as LanguageCode]) || VOICES_BY_LANGUAGE.es
}

// One-sentence canned intro per language, played when the user picks a voice
// in the chat top bar's voice dropdown so they can hear it right away.
const VOICE_PREVIEW_BY_LANGUAGE: Record<LanguageCode, string> = {
  es: '¡Hola! Así suena mi voz cuando te ayudo a practicar español.',
  fr: 'Bonjour ! Voici à quoi ressemble ma voix quand je t\'aide à pratiquer le français.',
}

export function previewLine(code?: string | null): string {
  return (
    (code !== null && VOICE_PREVIEW_BY_LANGUAGE[code as LanguageCode]) ||
    VOICE_PREVIEW_BY_LANGUAGE.es
  )
}
