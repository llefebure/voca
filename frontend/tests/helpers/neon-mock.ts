import { vi } from 'vitest'

/**
 * Mock of `@/lib/neon`'s native client, covering the query surface Voca's
 * pages use (select/eq/order/single/maybeSingle + upsert/update/insert
 * chains), with canned data and no network.
 *
 * Data is configured per table; every query builder method is a pass-through,
 * so tests pin the *result* for a `(table, terminator)` pair rather than the
 * filter clauses — that's all the UI ever needs to render.
 */

export type FakeUser = { id: string; email?: string }

type TableConfig = {
  /** Result for chains that await without a terminator (list queries). */
  select?: unknown[] | (() => unknown[])
  /**
   * Total reported by the `.range()` terminator (count='exact' pages); default
   * is the full configured `select` list length.
   */
  count?: number | (() => number)
  /** Result for `.maybeSingle()`; default null. */
  maybeSingle?: unknown | (() => unknown | null)
  /** Result for `.single()`; default null. */
  single?: unknown | (() => unknown)
  /** `{ error }` returned by write chains (upsert/update/insert); default null. */
  writeError?: (() => { message: string } | null) | { message: string } | null
  /** Called with the eq-filter id when a delete on this table resolves — lets
   * tests keep the canned rows consistent with the delete. */
  onDelete?: (id: unknown) => void
}

export type NeonMockOptions = {
  /** Signed-in user; null tests the signed-out paths. */
  user?: FakeUser | null
  tables?: Record<string, TableConfig>
}

type NativeSessionState = {
  data: {
    session: { token: string } & FakeUser
    user: FakeUser
  } | null
  isPending: boolean
}

export type NeonMock = {
  /** Publish the current session to `useSession.subscribe` listeners. */
  emitSessionChange: () => void
  from: ReturnType<typeof vi.fn>
  auth: {
    getSession: ReturnType<typeof vi.fn>
    useSession: { subscribe: ReturnType<typeof vi.fn> }
    signIn: { email: ReturnType<typeof vi.fn> }
    signUp: { email: ReturnType<typeof vi.fn> }
    signOut: ReturnType<typeof vi.fn>
  }
  /** Switch the signed-in user; call `emitSessionChange` to notify. */
  setUser: (next: FakeUser | null) => void
  /** Every write op performed, in order: upsert/update/insert/delete. */
  writes: Array<{ table: string; op: 'insert' | 'upsert' | 'update' | 'delete'; row: unknown }>
  /** Every query chain built, in order (or-filters, eq filters, range args). */
  chains: ChainRecord[]
}

/** Observation point for what a page's query builder did (see `mock.chains`). */
export type ChainRecord = {
  table: string
  /** `.or(...)` expressions, in order — e.g. the library's ilike search filter. */
  orFilters: string[]
  /** `eq(column, value)` calls, in order. */
  filters: Array<[string, unknown]>
  /** `.range(first, last)` args when the chain was awaited through it. */
  range: [number, number] | null
  /** Whether a write chain ended in `.select(...)` (delete-confirmation shape). */
  writeSelected: boolean
}

export function createNeonMock(options: NeonMockOptions = {}): NeonMock {
  const tables = options.tables ?? {}
  const writes: Array<{ table: string; op: 'insert' | 'upsert' | 'update' | 'delete'; row: unknown }> = []
  const chains: ChainRecord[] = []
  let currentUser: FakeUser | null =
    options.user === undefined ? { id: 'test-user' } : options.user

  const sessionListeners = new Set<(state: NativeSessionState) => void>()

  function currentSessionState(): NativeSessionState {
    return {
      data: currentUser
        ? {
            session: { token: 'test-token', ...currentUser },
            user: currentUser,
          }
        : null,
      isPending: false,
    }
  }

  function emitSessionChange() {
    const state = currentSessionState()
    sessionListeners.forEach((listener) => listener(state))
  }

  function value(cfgEntry: unknown): unknown {
    return typeof cfgEntry === 'function' ? cfgEntry() : cfgEntry
  }

  function makeChain(table: string): PromiseLike<unknown> & Record<string, unknown> {
    const cfg: TableConfig = tables[table] ?? {}
    let isWrite = false
    const record: ChainRecord = {
      table,
      orFilters: [],
      filters: [],
      range: null,
      writeSelected: false,
    }
    chains.push(record)

    const chain = {
      select: () => {
        if (isWrite) record.writeSelected = true // delete/update + select shape
        return chain
      },
      eq: (column: string, value: unknown) => {
        record.filters.push([column, value])
        return chain
      },
      neq: () => chain,
      in: () => chain,
      gte: () => chain,
      lte: () => chain,
      gt: () => chain,
      lt: () => chain,
      or: (expression: string) => {
        record.orFilters.push(expression)
        return chain
      },
      order: () => chain,
      limit: () => chain,
      range: (first: number, last: number) => {
        record.range = [first, last]
        return chain
      },
      insert: (row: unknown) => {
        isWrite = true
        writes.push({ table, op: 'insert', row })
        return chain
      },
      upsert: (row: unknown) => {
        isWrite = true
        writes.push({ table, op: 'upsert', row })
        return chain
      },
      update: (row: unknown) => {
        isWrite = true
        writes.push({ table, op: 'update', row })
        return chain
      },
      delete: () => {
        isWrite = true
        writes.push({ table, op: 'delete', row: undefined })
        return chain
      },
      maybeSingle: () =>
        Promise.resolve({
          data: cfg.maybeSingle !== undefined ? value(cfg.maybeSingle) : null,
          error: null,
        }),
      single: () =>
        Promise.resolve({
          data: cfg.single !== undefined ? value(cfg.single) : null,
          error: null,
        }),
      then: (
        onFulfilled?: (value: { data: unknown; error: unknown; count?: unknown }) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => {
        // Write chain: null data, unless it ended in `.select(...)` — the
        // delete-confirmation shape the real client answers with affected rows.
        if (isWrite) {
          const error = cfg.writeError ? value(cfg.writeError) : null
          let data: unknown = null
          const idFilter = [...record.filters].reverse().find(([column]) => column === 'id')
          if (record.writeSelected && !error) {
            data = [{ id: idFilter ? idFilter[1] : 'row' }]
          }
          if (!error && cfg.onDelete && idFilter) {
            cfg.onDelete(idFilter[1])
          }
          return Promise.resolve({ data, error }).then(onFulfilled, onRejected)
        }
        // `.range(first, last)` terminator: a paged page plus `count` (exact
        // total from count='exact'), sliced off the configured `select` rows.
        if (record.range) {
          const full = cfg.select !== undefined ? value(cfg.select) : []
          const list = Array.isArray(full) ? full : full != null ? [full] : []
          const [first, last] = record.range
          const data = list.slice(first, last + 1)
          const count = cfg.count !== undefined ? value(cfg.count) : list.length
          return Promise.resolve({ data, count, error: null }).then(onFulfilled, onRejected)
        }
        // Bare await = a plain list query (`.select(...)....eq(...)` chains).
        // `.maybeSingle()` / `.single()` carry their own table values above.
        const data = cfg.select !== undefined ? value(cfg.select) : []
        return Promise.resolve({ data, error: null }).then(onFulfilled, onRejected)
      },
    }
    return chain as unknown as PromiseLike<unknown> & Record<string, unknown>
  }

  const from = vi.fn((table: string) => makeChain(table))

  // The real client is a plain object here; pages only use `.auth` / `.from`.
  // Closures read `currentUser` so tests can swap the signed-in user at runtime.
  return {
    emitSessionChange,
    setUser: (next: FakeUser | null) => {
      currentUser = next
    },
    from,
    writes,
    chains,
    auth: {
      getSession: vi.fn(async () => ({
        data: currentUser
          ? {
              // `token` is the native Better Auth JWT field; the TTS gate
              // memo (lib/tts-session.ts) reads it in pages that speak.
              session: { token: 'test-token', ...currentUser },
              user: currentUser,
            }
          : null,
        error: null,
      })),
      useSession: {
        subscribe: vi.fn((callback: (state: NativeSessionState) => void) => {
          sessionListeners.add(callback)
          // Nanostores subscribe fires immediately with the current state.
          callback(currentSessionState())
          return () => sessionListeners.delete(callback)
        }),
      },
      signIn: {
        email: vi.fn(async () => ({
          data: { user: currentUser, session: currentUser },
          error: null,
        })),
      },
      signUp: {
        email: vi.fn(async () => ({
          data: { user: currentUser, session: currentUser },
          error: null,
        })),
      },
      signOut: vi.fn(async () => {
        currentUser = null
        emitSessionChange()
        return { error: null }
      }),
    },
  }
}
