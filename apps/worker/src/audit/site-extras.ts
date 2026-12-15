import { MOCK_SITES } from '@appzeto/integrations';
import { BOT_NAME, registrableDomain, safeFetch } from '@appzeto/shared';
import robotsParser from 'robots-parser';
import type { FixtureResolver } from '../browser/pool';
import type { SiteExtras } from './checks';

/** Minimal GET used by the audit: real network through the SSRF-safe fetch, or fixtures. */
export type SimpleGet = (url: string) => Promise<{ status: number; url: string; body: string }>;

export const networkGet: SimpleGet = async (url) => {
  const r = await safeFetch(url, { timeoutMs: 10_000, maxBytes: 1024 * 1024 });
  return { status: r.status, url: r.url, body: r.body };
};

export const mockSiteResolver: FixtureResolver = (url) => {
  const u = new URL(url);
  const site = MOCK_SITES[u.hostname];
  const body = site?.[u.pathname] ?? site?.[u.pathname.replace(/\/$/, '') || '/'];
  if (!body) return null;
  return { status: 200, contentType: u.pathname.endsWith('.txt') ? 'text/plain' : 'text/html; charset=utf-8', body };
};

export const fixtureGet: SimpleGet = async (url) => {
  const hit = mockSiteResolver(url);
  // Mock sites are "served" over https; the http:// variant redirects like a well-configured site.
  return hit ? { status: hit.status, url: url.replace(/^http:/, 'https:'), body: hit.body } : { status: 404, url, body: '' };
};

export async function loadRobots(get: SimpleGet, origin: string) {
  try {
    const r = await get(`${origin}/robots.txt`);
    if (r.status >= 500) return { found: null as boolean | null, robots: robotsParser(`${origin}/robots.txt`, 'User-agent: *\nDisallow: /'), error: `HTTP ${r.status}` };
    const found = r.status < 400;
    return { found: found as boolean | null, robots: robotsParser(`${origin}/robots.txt`, found ? r.body : '') };
  } catch (err) {
    // Unknown robots policy: be conservative and audit nothing beyond the home page.
    return { found: null as boolean | null, robots: robotsParser(`${origin}/robots.txt`, 'User-agent: *\nDisallow: /'), error: (err as Error).message };
  }
}

export async function collectSiteExtras(
  get: SimpleGet,
  homeUrl: string,
  links: { href: string; foundOn: string }[],
  robots: { found: boolean | null; robots: ReturnType<typeof robotsParser> },
  maxLinks: number,
): Promise<SiteExtras> {
  const home = new URL(homeUrl);
  const domain = registrableDomain(home.hostname);

  let httpRedirectsToHttps: boolean | null = null;
  if (home.protocol === 'https:') {
    try {
      const r = await get(`http://${home.host}/`);
      httpRedirectsToHttps = r.url.startsWith('https://');
    } catch {
      httpRedirectsToHttps = null; // port 80 closed or timed out: not a finding we can state
    }
  }

  let sitemapFound: boolean | null = robots.robots.getSitemaps().length > 0 ? true : null;
  if (sitemapFound === null) {
    try {
      const r = await get(`${home.origin}/sitemap.xml`);
      sitemapFound = r.status < 400 && /<(urlset|sitemapindex)/i.test(r.body);
    } catch {
      sitemapFound = null;
    }
  }

  const internal = new Map<string, string>();
  for (const l of links) {
    try {
      const u = new URL(l.href);
      if (!/^https?:$/.test(u.protocol) || registrableDomain(u.hostname) !== domain) continue;
      if (/\.(pdf|jpe?g|png|gif|webp|svg|zip|mp4)(\?|$)/i.test(u.pathname)) continue;
      u.hash = '';
      if (!internal.has(u.toString()) && robots.robots.isAllowed(u.toString(), BOT_NAME) !== false) internal.set(u.toString(), l.foundOn);
    } catch {
      /* malformed */
    }
  }
  const brokenLinks: SiteExtras['brokenLinks'] = [];
  for (const [url, foundOn] of [...internal.entries()].slice(0, maxLinks)) {
    try {
      const r = await get(url);
      if (r.status >= 400) brokenLinks.push({ url, status: r.status, foundOn });
    } catch (err) {
      const msg = (err as Error).message;
      // Our own safety limits (size, content type) are not broken links.
      if (!/exceeded|too large|not accepted|redirect/i.test(msg)) brokenLinks.push({ url, status: msg.slice(0, 60), foundOn });
    }
  }

  const all = links.map((l) => l.href);
  return {
    httpRedirectsToHttps,
    sitemapFound,
    robotsTxtFound: robots.found,
    brokenLinks,
    aggregatorLinks: [...new Set(all.filter((h) => /zomato|swiggy|ubereats|doordash|talabat|booking\.com|makemytrip|goibibo|agoda|airbnb|practo|1mg|pharmeasy|urbancompany|justdial/i.test(h)))],
    appStoreLinks: [...new Set(all.filter((h) => /play\.google\.com\/store\/apps|apps\.apple\.com/i.test(h)))],
  };
}
