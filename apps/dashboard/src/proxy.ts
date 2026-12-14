import { type NextRequest, NextResponse } from 'next/server';

/**
 * Optimistic page guard: no session cookie → sign-in page. The API still checks every
 * request; an expired or revoked session is caught by /bff and sends the user here.
 */
export function proxy(req: NextRequest) {
  const signedIn = Boolean(req.cookies.get('az_rt')?.value);
  const { pathname, search } = req.nextUrl;
  if (pathname === '/login') {
    return signedIn ? NextResponse.redirect(new URL('/', req.url)) : NextResponse.next();
  }
  if (!signedIn) {
    const url = new URL('/login', req.url);
    if (pathname !== '/') url.searchParams.set('next', pathname + search);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!bff/|_next/|brand/|favicon.ico|icon|apple-icon|robots.txt).*)'],
};
