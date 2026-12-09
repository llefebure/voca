// Central configuration for where Voca's services live.
// Speech synthesis config lives in `lib/languages.ts` + `lib/phonon-tts.ts`.

/** FastAPI backend, reachable from the browser (CORS allows the Next.js origin). */
export const BACKEND_URL =
  process.env.NEXT_PUBLIC_BACKEND_URL ?? "http://localhost:8000"
