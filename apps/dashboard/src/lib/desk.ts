/**
 * The panel has two sides that never mix: India at "/" and International under "/international".
 * The side is part of the address, so two tabs can show different sides and links keep working.
 */
export type Desk = 'india' | 'international';
export const INTERNATIONAL_PREFIX = '/international';

/** Pages and endpoints that belong to no side. */
const NEUTRAL = /^\/(bff|brand|brief|login|_next)(\/|$)/;

/** Splits the browser's path into the side and the page behind it. */
export function splitDesk(pathname: string): { desk: Desk; path: string } {
  if (pathname === INTERNATIONAL_PREFIX) return { desk: 'international', path: '/' };
  if (pathname.startsWith(`${INTERNATIONAL_PREFIX}/`)) return { desk: 'international', path: pathname.slice(INTERNATIONAL_PREFIX.length) };
  return { desk: 'india', path: pathname };
}

/** The address of a page on one side. Other sites, files and already-prefixed links stay as they are. */
export function deskHref(desk: Desk, href: string): string {
  if (desk === 'india' || !href.startsWith('/') || href.startsWith('//') || NEUTRAL.test(href)) return href;
  if (splitDesk(href.split(/[?#]/)[0]!).desk === 'international') return href;
  return href === '/' ? INTERNATIONAL_PREFIX : INTERNATIONAL_PREFIX + (/^\/[?#]/.test(href) ? href.slice(1) : href);
}

/** The side this browser tab shows (browser only). */
export const currentDesk = (): Desk => splitDesk(window.location.pathname).desk;
