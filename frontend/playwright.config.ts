import { defineConfig } from '@playwright/test'

/**
 * Browser smoke suite. Requires the dev stack (`uv run task dev`) — Neon,
 * backend FastAPI on :8000, and the Next.js dev server on :3000. No webServer
 * directive: the stack is already the developer's environment.
 * Run it exclusively with `uv run task test:e2e` — the canonical path that
 * also exports the seeder's env (task-level dotenv, src/voca/.env); direct
 * `npx playwright test` runs are not supported.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  retries: 0,
  reporter: [['list']],
  outputDir: 'e2e/.results',
  use: {
    // Dev server port is per worktree (stack mode): E2E_BASE_URL is passed
    // by `uv run task test:e2e`; defaults to the main checkout's :3000.
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'setup',
      testMatch: /auth\.setup\.mjs/,
    },
    {
      name: 'smoke',
      testMatch: /smoke\.spec\.mjs/,
      use: { storageState: 'e2e/.auth/user.json' },
      dependencies: ['setup'],
    },
    {
      // The redesigned first-run flow (signup → pick → guided conversation).
      // It forges its own fresh browser context (the smoke storage state is a
      // fully onboarded user); it still depends on setup for the seeded stack.
      name: 'onboarding',
      testMatch: /onboarding\.spec\.mjs/,
      dependencies: ['setup'],
    },
    {
      // The onboarding handoff click-through with an intercepted /chat stream
      // (deterministic; no live LLM). Authenticated like the smoke project.
      name: 'handoff',
      testMatch: /onboarding-handoff\.spec\.mjs/,
      use: { storageState: 'e2e/.auth/user.json' },
      dependencies: ['setup'],
    },
    {
      // Responsive chat/panel layout regression (issue #43) with an
      // intercepted synthetic panel stream; no live LLM.
      name: 'chat-panel',
      testMatch: /chat-panel\.spec\.mjs/,
      use: { storageState: 'e2e/.auth/user.json' },
      dependencies: ['setup'],
    },
  ],
})
