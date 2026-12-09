import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * lib/supabase.ts builds the Neon client at module scope. Every data call
 * site runs in the browser (effects), but the module itself is imported by
 * the whole server graph — prerendering /_not-found imports it WITHOUT the
 * gitignored env files. The neon-js client construction must therefore be
 * gated on the env being present: absent, the module imports fine and the
 * stub fails loudly (with the missing-env message) on FIRST USE; present,
 * the client is built with exactly that URL.
 *
 * These tests drive the module-scope env via resetModules + dynamic import
 * (real .env handling is Next's; vitest never sets NEXT_PUBLIC_*).
 */

const neonJs = vi.hoisted(() => ({ createClient: vi.fn() }))

vi.mock('@neon/neon-js/supabase', () => ({
  createClient: neonJs.createClient,
}))

function importLib(env?: string) {
  vi.resetModules()
  if (env === undefined) delete process.env.NEXT_PUBLIC_NEON_URL
  else process.env.NEXT_PUBLIC_NEON_URL = env
  const mod = import('@/lib/supabase')
  return mod
}

beforeEach(() => {
  // restoreAllMocks (afterEach) undoes implementations but not call history.
  neonJs.createClient.mockClear()
})

afterEach(() => {
  delete process.env.NEXT_PUBLIC_NEON_URL
  vi.restoreAllMocks()
})

describe('the neon client construction', () => {
  it('builds the client with NEXT_PUBLIC_NEON_URL when it is set', async () => {
    neonJs.createClient.mockReturnValue({ marker: 'client' })

    const { supabase } = await importLib('https://ep-x.c-1.us-east-1.aws.neon.build/neondb')

    expect(neonJs.createClient).toHaveBeenCalledTimes(1)
    expect(neonJs.createClient).toHaveBeenCalledWith('https://ep-x.c-1.us-east-1.aws.neon.build/neondb')
    expect(supabase).toEqual({ marker: 'client' })
  })

  it('imports without env files and fails loudly on first use, not at import', async () => {
    const { supabase } = await importLib(undefined)

    expect(neonJs.createClient).not.toHaveBeenCalled()
    // A property read stays inert (nothing throws at import/prop access)...
    expect(() => void (supabase as { auth?: unknown }).auth).not.toThrow()
    // ...only the first CALL blows up with the env guidance.
    expect(() => supabase.from('profiles' as never)).toThrow(/NEXT_PUBLIC_NEON_URL/)
  })
})
