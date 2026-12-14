import { type NextRequest, NextResponse } from 'next/server';
import { apiUrl, forwardHeaders, isSameOriginMutation, setSessionCookies, type TokenPair } from '@/lib/server/session';

export async function POST(req: NextRequest) {
  if (!isSameOriginMutation(req)) return NextResponse.json({ statusCode: 403, message: 'Cross-site request refused' }, { status: 403 });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ statusCode: 400, message: 'Invalid request' }, { status: 400 });
  }
  try {
    const r = await fetch(apiUrl('auth/login'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...forwardHeaders(req) },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({ message: 'Sign-in failed' }));
      return NextResponse.json({ statusCode: r.status, message: r.status === 429 ? 'Too many attempts. Wait a minute and try again.' : (err.message ?? 'Sign-in failed') }, { status: r.status });
    }
    const pair = (await r.json()) as TokenPair;
    const res = NextResponse.json({ ok: true });
    setSessionCookies(res, pair);
    return res;
  } catch {
    return NextResponse.json({ statusCode: 502, message: 'The API is not reachable right now' }, { status: 502 });
  }
}
