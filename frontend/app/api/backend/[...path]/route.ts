import { BACKEND_URL } from '@/lib/backend-url'

// Same-origin bridge to the private FastAPI service. The browser only ever
// sees this Next.js origin; this handler forwards allowlisted endpoints to the
// backend over its service binding (`BACKEND_URL`), preserving the caller's
// Authorization header and query string. Anything not listed here (chat, TTS
// assets, health) has its own dedicated route or is intentionally unreachable.
const ALLOWED_ROUTES: Record<string, ReadonlySet<string>> = {
  sessions: new Set(['GET']),
  'sessions/start': new Set(['POST']),
  'sessions/end': new Set(['POST']),
  'onboarding/start': new Set(['POST']),
  translate: new Set(['POST']),
}

type RouteContext = { params: Promise<{ path: string[] }> }

function backendUrl(path: string[], search: string): string {
  return `${BACKEND_URL}/${path.join('/')}${search}`
}

async function proxy(request: Request, context: RouteContext): Promise<Response> {
  const { path } = await context.params
  const route = path.join('/')
  const methods = Object.prototype.hasOwnProperty.call(ALLOWED_ROUTES, route)
    ? ALLOWED_ROUTES[route]
    : undefined
  if (!methods?.has(request.method)) {
    return Response.json({ error: 'Not found' }, { status: 404 })
  }

  const headers = new Headers()
  const authorization = request.headers.get('authorization')
  if (authorization) headers.set('Authorization', authorization)
  const contentType = request.headers.get('content-type')
  if (contentType) headers.set('Content-Type', contentType)

  const body =
    request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.text()

  try {
    const upstream = await fetch(backendUrl(path, new URL(request.url).search), {
      method: request.method,
      headers,
      body,
      signal: request.signal,
    })
    const responseHeaders = new Headers({ 'Cache-Control': 'no-store' })
    const upstreamType = upstream.headers.get('content-type')
    if (upstreamType) responseHeaders.set('Content-Type', upstreamType)
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders })
  } catch {
    return Response.json({ error: 'Backend unavailable' }, { status: 502 })
  }
}

export { proxy as GET, proxy as POST }
