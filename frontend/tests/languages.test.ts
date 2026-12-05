import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LANGUAGE,
  SUPPORTED_LANGUAGES,
  languageName,
  previewLine,
  ttsFor,
  voicesFor,
} from '@/lib/languages'

// The DB's `public.language_code` domain in supabase/migrations/ is the single
// canonical definition of the supported-language codes; this map must mirror
// it (see the comment in lib/languages.ts).
const MIGRATIONS_DIR = path.resolve(__dirname, '../../supabase/migrations')
const DOMAIN_LINE =
  /CREATE\s+DOMAIN\s+public\.language_code\s+AS\s+TEXT\s+CHECK\s*\(\s*VALUE\s+IN\s*\(([^)]*)\)\)/i
const DOMAIN_CHECK_LINE =
  /\blanguage_code\b.*CHECK\s*\(\s*VALUE\s+IN\s*\(([^)]*)\)\)/i

function parseCheckValues(capture: string): string[] {
  return capture.split(',').map((code) => code.trim().replace(/^['"]|['"]$/g, ''))
}

describe('languages', () => {
  it('exposes the supported languages in picker order (Spanish first)', () => {
    expect(SUPPORTED_LANGUAGES).toEqual([
      { code: 'es', name: 'Spanish' },
      { code: 'fr', name: 'French' },
    ])
    expect(DEFAULT_LANGUAGE).toBe('es')
  })

  it('languageName falls back to the default language for unknown/missing codes', () => {
    expect(languageName('es')).toBe('Spanish')
    expect(languageName('fr')).toBe('French')
    expect(languageName('de')).toBe('Spanish')
    expect(languageName(null)).toBe('Spanish')
    expect(languageName(undefined)).toBe('Spanish')
  })

  it('ttsFor returns the per-language speech model/voice', () => {
    expect(ttsFor('es')).toEqual({ model: 'phonon:40m-multilingual', voice: 'Alicia' })
    expect(ttsFor('fr')).toEqual({ model: 'phonon:40m-multilingual', voice: 'Coralie' })
    // The English entry is speech-only (the interface language — used by the
    // guided onboarding), never a learning-language option.
    expect(ttsFor('en')).toEqual({ model: 'phonon:40m-multilingual', voice: 'Zoey' })
    // Unknown languages still resolve to a (sensible default) config.
    expect(ttsFor('de')).toEqual({ model: 'phonon:40m-multilingual', voice: 'Alicia' })
  })

  it('voicesFor lists each language\'s native voices including the default', () => {
    const es = voicesFor('es')
    expect(es).toContain('Alicia')
    expect(es).not.toContain('Hélène')
    const fr = voicesFor('fr')
    expect(fr).toContain('Coralie')
    expect(fr).not.toContain('Alicia')
    // Unknown languages still resolve to a (sensible default) catalog.
    expect(voicesFor('de')).toEqual(es)
    // The pinned TTS default is always a valid pick of its own catalog.
    expect(es).toContain(ttsFor('es').voice)
    expect(fr).toContain(ttsFor('fr').voice)
  })

  it('previewLine gives each language a canned intro and falls back to the default', () => {
    expect(previewLine('es')).toBe('¡Hola! Así suena mi voz cuando te ayudo a practicar español.')
    expect(previewLine('fr')).toMatch(/^Bonjour !/)
    expect(previewLine()).toBe(previewLine('es'))
    expect(previewLine('de')).toBe(previewLine('es'))
  })

  it('mirrors the language_code domain defined in the migrations', () => {
    const lines: string[] = []
    for (const file of readdirSync(MIGRATIONS_DIR).sort()) {
      lines.push(...readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8').split('\n'))
    }
    // The canonical list evolves across migrations: the baseline's CREATE
    // DOMAIN line, superseded by later ALTER DOMAIN ... ADD CHECK migrations
    // (one per added language, each re-listing the full set) — the most recent
    // definition, in migration order, wins.
    const checkMatches = lines
      .map((line) => DOMAIN_CHECK_LINE.exec(line))
      .filter((m): m is RegExpExecArray => m !== null)
    expect(checkMatches, 'language_code CHECK list missing from the migrations').not.toHaveLength(0)
    const createMatches = checkMatches.filter((m) => DOMAIN_LINE.exec(m.input))
    expect(createMatches, 'the language_code domain must be defined exactly once').toHaveLength(1)
    const domainCodes = parseCheckValues(checkMatches[checkMatches.length - 1][1]).sort()
    expect(SUPPORTED_LANGUAGES.map((lang) => lang.code)).toEqual(domainCodes)
  })
})
