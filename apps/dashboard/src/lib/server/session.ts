import type { NextRequest, NextResponse } from 'next/server';

/**
 * Session handling for the backend-for-frontend. The browser never sees API tokens:
 * both live in httpOnly cookies and every API call goes through /bff/*.
 */
export const ACCESS_COOKIE = 'az_at';
export const REFRESH_COOKIE = 'az_rt';

export interface TokenPair {
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

const API_BASE = (process.env.API_INTERNAL_URL ?? 'http://localhost:4000').replace(/\/$/, '');
export const apiUrl = (path: string) => `${API_BASE}/api/v1/${path.replace(/^\//, '')}`;

const secure = process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false';
const base = { httpOnly: true, secure, sameSite: 'lax' as const, path: '/' };

export function setSessionCookies(res: NextResponse, pair: TokenPair) {
  // Expire the access cookie a little early so we refresh before the API rejects it.
  res.cookies.set(ACCESS_COOKIE, pair.accessToken, { ...base, maxAge: Math.max(30, pair.accessTokenExpiresIn - 30) });
  res.cookies.set(REFRESH_COOKIE, pair.refreshToken, { ...base, expires: new Date(pair.refreshTokenExpiresAt) });
}

export function clearSessionCookies(res: NextResponse) {
  res.cookies.set(ACCESS_COOKIE, '', { ...base, maxAge: 0 });
  res.cookies.set(REFRESH_COOKIE, '', { ...base, maxAge: 0 });
}

/** Headers passed to the API so rate limits and audit logs see the real client. */
export function forwardHeaders(req: NextRequest): Record<string, string> {
  const h: Record<string, string> = {};
  const xff = req.headers.get('x-forwarded-for');
  if (xff) h['x-forwarded-for'] = xff;
  const ua = req.headers.get('user-agent');
  if (ua) h['user-agent'] = ua;
  return h;
}

export class ApiUnavailableError extends Error {}

/**
 * Refresh tokens rotate, and presenting an already-used refresh token revokes the whole
 * session (theft detection). Parallel requests with the same expired session must
 * therefore share one refresh: results are kept for 30 seconds per refresh token.
 */
const inflight = new Map<string, Promise<TokenPair | null>>();

export function refreshSession(refreshToken: string, fwd: Record<string, string>): Promise<TokenPair | null> {
  const hit = inflight.get(refreshToken);
  if (hit) return hit;
  const p = fetch(apiUrl('auth/refresh'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...fwd },
    body: JSON.stringify({ refreshToken }),
    cache: 'no-store',
  })
    .then(async (r) => {
      if (r.ok) return (await r.json()) as TokenPair;
      if (r.status === 401 || r.status === 400) return null;
      throw new ApiUnavailableError(`Refresh failed with ${r.status}`);
    })
    .catch((err) => {
      inflight.delete(refreshToken); // let a later request retry after an outage
      throw err instanceof ApiUnavailableError ? err : new ApiUnavailableError((err as Error).message);
    });
  inflight.set(refreshToken, p);
  setTimeout(() => inflight.delete(refreshToken), 30_000);
  return p;
}

/** Mutating requests must come from our own pages: same origin plus a custom header (no cross-site form can set it). */
export function isSameOriginMutation(req: NextRequest): boolean {
  if (req.headers.get('x-az-csrf') !== '1') return false;
  const origin = req.headers.get('origin');
  if (!origin) return true; // same-origin fetches may omit Origin on some browsers; the custom header still requires same-origin JS
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
