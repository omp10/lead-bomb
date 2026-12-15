import { type NextRequest, NextResponse } from 'next/server';
import {
  ACCESS_COOKIE,
  apiUrl,
  clearSessionCookies,
  forwardHeaders,
  isSameOriginMutation,
  REFRESH_COOKIE,
  refreshSession,
  setSessionCookies,
  type TokenPair,
} from '@/lib/server/session';
import { proxiedPath } from '@/lib/server/bff-rules';

/** Response headers worth passing through from the API. */
const PASS_HEADERS = ['content-type', 'content-disposition', 'cache-control', 'content-security-policy', 'x-content-type-options', 'content-length'];

async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const rel = proxiedPath(path);
  if (rel === null) return NextResponse.json({ statusCode: 404, message: 'Not found' }, { status: 404 });

  const method = req.method.toUpperCase();
  if (!['GET', 'HEAD'].includes(method) && !isSameOriginMutation(req)) {
    return NextResponse.json({ statusCode: 403, message: 'Cross-site request refused' }, { status: 403 });
  }

  let access = req.cookies.get(ACCESS_COOKIE)?.value;
  const refresh = req.cookies.get(REFRESH_COOKIE)?.value;
  if (!access && !refresh) return NextResponse.json({ statusCode: 401, message: 'Not signed in' }, { status: 401 });

  const fwd = forwardHeaders(req);
  let pair: TokenPair | null = null;
  try {
    if (!access && refresh) {
      pair = await refreshSession(refresh, fwd);
      if (!pair) return signedOut();
      access = pair.accessToken;
    }

    // Buffer the body so the request can be replayed once after a refresh.
    const body = ['GET', 'HEAD'].includes(method) ? undefined : await req.arrayBuffer();
    const target = apiUrl(rel) + req.nextUrl.search;
    // Event streams cannot carry headers, so they name their side in the address.
    const desk = req.headers.get('x-az-desk') ?? (rel === 'events' ? req.nextUrl.searchParams.get('desk') : null);
    const send = (token: string) =>
      fetch(target, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...fwd,
          ...(desk ? { 'x-az-desk': desk } : {}),
          ...(req.headers.get('content-type') ? { 'content-type': req.headers.get('content-type')! } : {}),
          accept: req.headers.get('accept') ?? '*/*',
        },
        body,
        cache: 'no-store',
        signal: req.signal, // closing the tab ends the upstream request (live updates)
        redirect: 'manual',
      });

    let upstream = await send(access!);
    if (upstream.status === 401 && refresh && !pair) {
      pair = await refreshSession(refresh, fwd);
      if (!pair) return signedOut();
      upstream = await send(pair.accessToken);
    }

    const headers = new Headers();
    for (const h of PASS_HEADERS) {
      const v = upstream.headers.get(h);
      if (v) headers.set(h, v);
    }
    if (upstream.headers.get('content-type')?.startsWith('text/event-stream')) {
      headers.set('cache-control', 'no-cache, no-transform');
      headers.set('x-accel-buffering', 'no');
    }
    const res = new NextResponse(upstream.body, { status: upstream.status, headers });
    if (pair) setSessionCookies(res, pair);
    if (upstream.status === 401) clearSessionCookies(res);
    return res;
  } catch (err) {
    if ((err as Error).name === 'AbortError') return new NextResponse(null, { status: 499 });
    return NextResponse.json({ statusCode: 502, message: 'The API is not reachable right now' }, { status: 502 });
  }
}

function signedOut() {
  const res = NextResponse.json({ statusCode: 401, message: 'Session expired' }, { status: 401 });
  clearSessionCookies(res);
  return res;
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
