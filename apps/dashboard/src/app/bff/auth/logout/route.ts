import { type NextRequest, NextResponse } from 'next/server';
import { ACCESS_COOKIE, apiUrl, clearSessionCookies, forwardHeaders, isSameOriginMutation, REFRESH_COOKIE } from '@/lib/server/session';

export async function POST(req: NextRequest) {
  if (!isSameOriginMutation(req)) return NextResponse.json({ statusCode: 403, message: 'Cross-site request refused' }, { status: 403 });
  const access = req.cookies.get(ACCESS_COOKIE)?.value;
  const refresh = req.cookies.get(REFRESH_COOKIE)?.value;
  if (access && refresh) {
    // Best effort: revoke the refresh token on the server too.
    await fetch(apiUrl('auth/logout'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${access}`, ...forwardHeaders(req) },
      body: JSON.stringify({ refreshToken: refresh }),
      cache: 'no-store',
    }).catch(() => undefined);
  }
  const res = NextResponse.json({ ok: true });
  clearSessionCookies(res);
  return res;
}
