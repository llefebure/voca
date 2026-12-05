import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PracticedLanguage } from '@/components/language-context'
import type { SupabaseMockOptions } from './helpers/supabase-mock'

// The sidebar language picker lists ONLY onboarded languages (per-language
// onboarding — see plans/per-language-onboarding.md) plus an "Add new
// language…" entry that routes to /onboarding. Non-onboarded rows never show.

const seed = vi.hoisted(() => {
  const seedRef = {
    profile: { id: 'test-user', target_language: 'es' },
    userLanguages: [] as Array<Partial<PracticedLanguage> & { language: string }>,
    tables: undefined as unknown as SupabaseMockOptions['tables'],
  }
  seedRef.tables = {
    profiles: { maybeSingle: () => seedRef.profile },
    user_languages: { select: () => seedRef.userLanguages },
  }
  return seedRef
})

vi.mock('@/lib/supabase', async () => {
  const { createSupabaseMock } = await import('./helpers/supabase-mock')
  return { supabase: createSupabaseMock({ tables: seed.tables as never }) }
})

vi.mock('next/navigation', async () => {
  const { createNavigationMock } = await import('./helpers/test-navigation')
  return createNavigationMock('/')
})

import { LanguageProvider } from '@/components/language-context'
import { Sidebar } from '@/components/sidebar'
import { navigationState } from './helpers/test-navigation'
import { supabase } from '@/lib/supabase'

const supabaseMock = supabase as unknown as import('./helpers/supabase-mock').SupabaseMock

function renderSidebar() {
  return render(
    <LanguageProvider>
      <Sidebar />
    </LanguageProvider>,
  )
}

/** Open the header language dropdown (Base UI menus open on press). */
async function openLanguageMenu() {
  const trigger = await screen.findByText('Spanish') // the trigger's label
  fireEvent.pointerDown(trigger)
  fireEvent.pointerUp(trigger)
  fireEvent.click(trigger)
  await screen.findByRole('menu')
}

beforeEach(() => {
  cleanup()
  navigationState.pushes.length = 0
  navigationState.replaces.length = 0
  seed.profile = { id: 'test-user', target_language: 'es' }
  seed.userLanguages = []
  supabaseMock.writes.length = 0
  supabaseMock.setUser({ id: 'test-user' })
})

afterEach(() => {
  cleanup()
})

describe('sidebar language picker', () => {
  it('lists only onboarded languages, with Add new language at the end', async () => {
    seed.userLanguages = [
      { language: 'es', last_practiced_at: '2026-03-01T10:00:00Z', onboarded_at: '2026-02-01T10:00:00Z' },
      // Practiced but never onboarded: invisible to the picker.
      { language: 'fr', last_practiced_at: '2026-03-05T10:00:00Z', onboarded_at: null },
    ]
    renderSidebar()
    await openLanguageMenu()

    expect(screen.getByRole('menuitemcheckbox', { name: 'Spanish' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitemcheckbox', { name: 'French' })).not.toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /add new language/i })).toBeInTheDocument()
  })

  it('pushes /onboarding from Add new language', async () => {
    seed.userLanguages = [
      { language: 'es', last_practiced_at: '2026-03-01T10:00:00Z', onboarded_at: '2026-02-01T10:00:00Z' },
    ]
    renderSidebar()
    await openLanguageMenu()

    fireEvent.click(screen.getByRole('menuitem', { name: /add new language/i }))

    await waitFor(() => expect(navigationState.pushes).toContain('/onboarding'))
  })

  it('offers no languages at all before the first onboarding concludes', async () => {
    renderSidebar() // no user_languages rows yet (first run in progress)
    await openLanguageMenu() // trigger carries the pointer's language label

    expect(screen.queryByRole('menuitemcheckbox')).not.toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /add new language/i })).toBeInTheDocument()
  })
})
