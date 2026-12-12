<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Testing (this app)

- **Unit tests** (`frontend/tests/`, Vitest + RTL, offline): run `npm run test` or `uv run task check:frontend`. Neon is mocked via `tests/helpers/neon-mock.ts` (canned per-table rows), `next/navigation` via `tests/helpers/test-navigation.ts`; `pages-smoke.test.tsx` smoke-renders every route (recharts is mocked there: its ResponsiveContainer never lets `act()` settle in jsdom). Extend these when adding pages/components.
- **E2E smoke** (`frontend/e2e/`, Playwright): run `uv run task test:e2e` with the dev stack (`uv run task dev`) up — that task is the canonical AND only supported invocation (it exports the seeder's env via task dotenv). Extra Playwright args pass through: e.g. `uv run task test:e2e -- -g progress` or `-- --ui`. Visits every route signed in and fails on uncaught page errors / console errors.
- Gotchas learned here: React's `use(params)` on a raw resolved promise never resumes under RTL — pass a promise pre-tagged `{ status: 'fulfilled', value }` (see `detailPageParams` in `tests/pages-smoke.test.tsx`); page smoke renders settle with real timers instead of `act()`. Next 16 differs from older knowledge — read the block above before writing Next code.

## TTS playback debugging (`voca-tts-debug`, issue #45)

Speech playback is generation-owned and newest-`speak()`-wins across hook
instances (chat auto-play/replay and the voice picker preview). For the
AirPods/Bluetooth investigation there is an **opt-in** diagnostics flag:

```js
localStorage.setItem('voca-tts-debug', '1') // then reload
// ... reproduce; filter the console for [voca-tts]
localStorage.removeItem('voca-tts-debug')   // off again
```

It is off by default, has no UI, and never logs message text (message ids and
lengths only). Everything is guarded, so missing `mediaDevices`,
`userActivation`, or `sinkId` support changes nothing. When enabled it logs:

- speak/stop generation, global arbiter claim/preempt/release, and playback
  ownership/release reasons (including stale resolutions);
- synthesis start/end/duration and the phonon inference backend
  (`device`, `deviceReason`, `threads`, `threadsReason`) — this is the
  WebGPU/CPU inference route, **not** the speaker;
- `play()` start/resolve/reject, media `playing`/`waiting`/`stalled`/`pause`/
  `ended`/`error`, with `currentTime`, `readyState`, `paused`, `volume`,
  `muted`, and `sinkId` when exposed;
- `navigator.userActivation`, live-element count, and `audiooutput` snapshots
  from `enumerateDevices()` plus `devicechange` (labels may be empty without
  permission).

Implementation: `lib/speech-debug.ts`; the lifecycle it observes lives in
`lib/use-speech.ts` (owned playback record + module-level arbiter).

### Evidence workflow (owner hardware pass)

CI/jsdom proves ordering and cleanup only; it cannot certify Bluetooth audio.
For the issue's AirPods "Done when", run Chrome with the flag on and capture
the console plus `chrome://media-internals`:

1. Built-in speakers first: first/second auto-play, replay, stop during
   synthesis, rapid replay clicks.
2. AirPods connected **before** page load/sign-in, then a pass with them
   connected **after** load; if feasible, disconnect/reconnect mid-session.
3. For each glitch record OS/Chrome/AirPods model, whether audio resumes
   mid-sentence or restarts, `play()` outcome, `waiting`/`stalled`,
   `currentTime` before/after, `devicechange`/`sinkId`, live-element count,
   and `tts.device`/`deviceReason`.
4. Classify before proposing any Phase 3 workaround: >1 live/playing element
   or an old generation reaching `play()` is an app bug; `play()` rejection
   is autoplay/user activation; `waiting`/`stalled`/sink or `devicechange`
   with a `currentTime` discontinuity points at the Chromium/OS route; one
   stable element with no JS events but an audible level/timbre change is
   likely outside app control (consider a Chrome report). Do not add
   `setSinkId`, Web Audio rewrites, silent priming loops, or device pickers
   without that evidence and a new owner-approved plan.
