'use client'

import * as React from 'react'
import { neon } from '@/lib/neon'
import { DEFAULT_LANGUAGE } from '@/lib/languages'

/**
 * The active learning language and the user's practiced languages, shared by the
 * sidebar toggle and every page (mounted in the root layout).
 *
 * `profiles.target_language` is the *target language pointer*: the language being
 * practiced right now. Per-language practice stamps live in the `user_languages`
 * table, one row per language the user has practiced — rows for directly-picked
 * languages are created lazily when a session starts.
 *
 * If no user is signed in, the context stays empty; the pages themselves redirect
 * to /auth as they do today.
 */

export type PracticedLanguage = {
  language: string
  last_practiced_at: string | null
  /** When the guided onboarding for this language concluded (NULL: picked but
   * never finished — such languages never show in the picker). */
  onboarded_at: string | null
}

const LanguageContext = React.createContext<LanguageContextValue | null>(null)

export type LanguageContextValue = {
  /** The language the user is practicing right now (profiles.target_language). */
  activeLanguage: string | null
  /** The user's language rows, most recently practiced first. */
  practicedLanguages: PracticedLanguage[]
  /** The rows with a completed onboarding — the picker's language list. */
  onboardedLanguages: PracticedLanguage[]
  /** True until the profile pointer + language rows have loaded. */
  loading: boolean
  /** Switch the target language; persists to profiles.target_language. */
  toggleLanguage: (code: string) => Promise<void>
  /** Refetch after external changes. */
  refresh: () => Promise<void>
}

function sortByLastPracticed(rows: PracticedLanguage[]): PracticedLanguage[] {
  return [...rows].sort((a, b) => {
    const aAt = a.last_practiced_at ?? ''
    const bAt = b.last_practiced_at ?? ''
    // Rows never practiced sink to the bottom; otherwise newest first.
    if (!aAt && !bAt) return 0
    if (!aAt) return 1
    if (!bAt) return -1
    return bAt.localeCompare(aAt)
  })
}

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  // Mounted in the root layout (app/layout.tsx) so every page can read it.
  const [activeLanguage, setActiveLanguage] = React.useState<string | null>(null)
  const [practicedLanguages, setPracticedLanguages] = React.useState<PracticedLanguage[]>([])
  const [loading, setLoading] = React.useState(true)

  const refresh = React.useCallback(async () => {
    const { data } = await neon.auth.getSession()
    const user = data?.user ?? null
    if (!user) {
      setActiveLanguage(null)
      setPracticedLanguages([])
      return
    }
    const [profileRes, languagesRes] = await Promise.all([
      neon.from('profiles').select('target_language').eq('id', user.id).maybeSingle(),
      neon.from('user_languages').select('*').eq('user_id', user.id),
    ])
    setActiveLanguage(profileRes.data?.target_language ?? DEFAULT_LANGUAGE)
    setPracticedLanguages(sortByLastPracticed((languagesRes.data as PracticedLanguage[]) ?? []))
  }, [])

  React.useEffect(() => {
    // The vanilla Better Auth client exposes its session atom as
    // `useSession` (not a React hook here). Its subscription fires with the
    // current state, then on auth changes, and mounting it also activates
    // Better Auth's focus/online/cross-tab session refresh handling.
    // Token refreshes keep the same user id and must not refetch language
    // rows, so only the initial settled state and user-id transitions refresh.
    let mounted = true
    let lastUserId: string | null | undefined
    const unsubscribe = neon.auth.useSession.subscribe(({ data, isPending }) => {
      if (isPending) return
      const nextUserId = data?.user?.id ?? null
      if (nextUserId === lastUserId) return
      lastUserId = nextUserId
      void refresh().finally(() => {
        if (mounted) setLoading(false)
      })
    })
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [refresh])

  const toggleLanguage = React.useCallback(
    async (code: string) => {
      setActiveLanguage(code)
      const { data } = await neon.auth.getSession()
      const user = data?.user ?? null
      if (!user || code === activeLanguage) return
      const { error } = await neon
        .from('profiles')
        .update({ target_language: code })
        .eq('id', user.id)
      if (error) {
        // Revert the optimistic switch; the pointer is the source of truth.
        setActiveLanguage(activeLanguage)
        return
      }
      // The newly active language moves to the front of the practiced list for the
      // dropdown ordering (its last_practiced_at is unchanged until a session starts).
      setPracticedLanguages((rows) =>
        sortByLastPracticed([
          ...rows.filter((row) => row.language !== code),
          { ...(rows.find((row) => row.language === code) ?? {
              language: code,
              last_practiced_at: null,
              onboarded_at: null,
            }) },
        ]),
      )
    },
    [activeLanguage],
  )

  const onboardedLanguages = React.useMemo(
    () => practicedLanguages.filter((row) => row.onboarded_at),
    [practicedLanguages],
  )

  const value = React.useMemo(
    () => ({
      activeLanguage,
      practicedLanguages,
      onboardedLanguages,
      loading,
      toggleLanguage,
      refresh,
    }),
    [activeLanguage, practicedLanguages, onboardedLanguages, loading, toggleLanguage, refresh],
  )

  return <LanguageContext value={value}>{children}</LanguageContext>
}

export function useLanguage(): LanguageContextValue {
  const context = React.use(LanguageContext)
  if (!context) {
    throw new Error('useLanguage must be used within a LanguageProvider (app/layout.tsx)')
  }
  return context
}
