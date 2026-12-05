import { vi } from 'vitest'

/**
 * Mock of `next/navigation` for jsdom tests. `usePathname` returns the current
 * module's pathname placeholder; `useRouter().push`/`.replace` are recorded so
 * tests can assert redirects (auth gates, onboarding pick, guided handoffs).
 */

export const navigationState = {
  pushes: [] as string[],
  replaces: [] as string[],
}

export function createNavigationMock(pathname = '/test') {
  // One router object per mock: real useRouter returns a stable instance, and
  // a fresh object per render would make `router` a churning effect dep on the
  // data-loading pages (unbounded refetch loops in tests with paged loads).
  const router = {
    push: vi.fn((href: string) => {
      navigationState.pushes.push(href)
    }),
    replace: vi.fn((href: string) => {
      navigationState.replaces.push(href)
    }),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  }
  return {
    useRouter: () => router,
    usePathname: () => pathname,
    useSearchParams: () => new URLSearchParams(),
    useParams: () => ({}),
    notFound: () => {
      throw new Error('next/navigation notFound() called (mock)')
    },
    redirect: () => {
      throw new Error('next/navigation redirect() called (mock)')
    },
  }
}
