import { type NextRequest, NextResponse } from 'next/server';
import { splitDesk } from '@/lib/desk';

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
  // "/international/leads" shows the same page as "/leads"; the address tells the page its side.
  const { desk, path } = splitDesk(pathname);
  return desk === 'international' ? NextResponse.rewrite(new URL(path + search, req.url)) : NextResponse.next();
}

export const config = {
  matcher: ['/((?!bff/|_next/|brand/|favicon.ico|icon|apple-icon|robots.txt).*)'],
};
