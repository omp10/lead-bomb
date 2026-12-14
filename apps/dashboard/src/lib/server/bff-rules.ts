/**
 * API paths the dashboard proxy must never forward: session endpoints (the proxy owns the
 * session and handles them itself), public endpoints meant for the internet only, and health.
 * Express matches routes case-insensitively, so the check is too.
 */
const BLOCKED = /^(auth\/(login|refresh|logout)|webhooks(\/|$)|u(\/|$)|integrations\/google\/callback|health)/i;

/** Returns the API-relative path to call, or null when the request must be refused. */
export function proxiedPath(segments: string[]): string | null {
  // Dot segments would be resolved by the URL parser into a different (possibly blocked) path.
  if (!segments.length || segments.some((s) => s === '' || s === '.' || s === '..')) return null;
  const rel = segments.map(encodeURIComponent).join('/');
  return BLOCKED.test(rel) ? null : rel;
}
