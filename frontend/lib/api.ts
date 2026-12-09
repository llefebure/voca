// Browser-side API configuration.
//
// The FastAPI backend is a private Vercel service (no public rewrite), so the
// browser calls the same-origin Next.js proxy at `/api/backend/*`; that route
// handler forwards to the backend over the service binding. Server-side
// callers (the API routes) use `lib/backend-url.ts` instead.
export const API_BASE = "/api/backend"
