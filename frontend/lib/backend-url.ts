// Server-only backend base URL for the Next.js route handlers.
//
// In the Vercel Services deployment the `backend` service is private: the
// frontend service declares a binding and Vercel injects its internal base URL
// as `BACKEND_URL` at runtime (functions only — never during `next build`).
// Outside Vercel (Taskfile dev, Vitest) fall back to the explicit env or the
// local uvicorn port.
const resolved =
  process.env.BACKEND_URL ??
  process.env.NEXT_PUBLIC_BACKEND_URL ??
  "http://localhost:8000"

/** No trailing slash, so `${BACKEND_URL}/chat` stays a single-slash path. */
export const BACKEND_URL = resolved.replace(/\/+$/, "")
