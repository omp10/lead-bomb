/**
 * Where to go after signing in. Only paths on this site are allowed: anything that a browser
 * would treat as another origin ("//evil.com", "/\evil.com", "/\t/evil.com", "https://…")
 * falls back to the home page.
 */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith('/')) return '/';
  try {
    const base = 'https://dashboard.invalid';
    const url = new URL(next, base);
    if (url.origin !== base) return '/';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/';
  }
}
