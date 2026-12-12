import * as cheerio from 'cheerio';
import type { BrowserContext } from 'playwright';
import { MOCK_SITES } from '@appzeto/integrations';
import { assertSafeUrl, safeFetch } from '@appzeto/shared';

export interface PageLink {
  href: string;
  text: string;
}

export interface PageSnapshot {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  html: string;
  links: PageLink[];
}

/** Opens pages of one site. Implementations: real browser, or fixtures for mock `.invalid` sites. */
export interface SiteFetcher {
  readonly kind: 'browser' | 'fixture';
  open(url: string): Promise<PageSnapshot>;
  /** robots.txt body, or null if the site has none (4xx). Throws when it cannot be determined. */
  robotsTxt(origin: string): Promise<string | null>;
}

export function extractLinks(html: string, baseUrl: string): PageLink[] {
  const $ = cheerio.load(html);
  const out: PageLink[] = [];
  $('a[href]').each((_, el) => {
    const raw = $(el).attr('href')!;
    if (/^(mailto|tel|javascript|data):/i.test(raw)) {
      if (/^(mailto|tel):/i.test(raw)) out.push({ href: raw, text: $(el).text().trim().slice(0, 100) });
      return;
    }
    try {
      const u = new URL(raw, baseUrl);
      u.hash = '';
      out.push({ href: u.toString(), text: $(el).text().replace(/\s+/g, ' ').trim().slice(0, 100) });
    } catch {
      /* ignore malformed */
    }
  });
  return out;
}

export class BrowserSiteFetcher implements SiteFetcher {
  readonly kind = 'browser' as const;

  constructor(
    private readonly context: BrowserContext,
    private readonly opts: { navigationTimeoutMs: number },
  ) {}

  async open(url: string): Promise<PageSnapshot> {
    assertSafeUrl(url);
    const page = await this.context.newPage();
    try {
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.opts.navigationTimeoutMs });
      // Let client-rendered sites settle, then scroll to trigger lazy-loaded content.
      await page.waitForLoadState('networkidle', { timeout: 4_000 }).catch(() => undefined);
      for (let i = 0; i < 3; i++) {
        await page.mouse.wheel(0, 1_500);
        await page.waitForTimeout(300);
      }
      const html = await page.content();
      const finalUrl = page.url();
      return { requestedUrl: url, finalUrl, status: response?.status() ?? 0, html, links: extractLinks(html, finalUrl) };
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  async robotsTxt(origin: string): Promise<string | null> {
    const res = await safeFetch(`${origin}/robots.txt`, { timeoutMs: 8_000, maxBytes: 512 * 1024 });
    if (res.status >= 400 && res.status < 500) return null;
    if (res.status >= 500) throw new Error(`robots.txt returned HTTP ${res.status}`);
    return res.body;
  }
}

/** Serves the fictional mock websites. Never touches the network. */
export class FixtureSiteFetcher implements SiteFetcher {
  readonly kind = 'fixture' as const;

  async open(url: string): Promise<PageSnapshot> {
    const u = new URL(url);
    const site = MOCK_SITES[u.hostname];
    const html = site?.[u.pathname] ?? site?.[u.pathname.replace(/\/$/, '') || '/'];
    if (!html) return { requestedUrl: url, finalUrl: url, status: 404, html: '<html><body>Not found</body></html>', links: [] };
    return { requestedUrl: url, finalUrl: url, status: 200, html, links: extractLinks(html, url) };
  }

  async robotsTxt(origin: string): Promise<string | null> {
    return MOCK_SITES[new URL(origin).hostname]?.['/robots.txt'] ?? null;
  }
}
