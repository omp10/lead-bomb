import * as cheerio from 'cheerio';
import robotsParser from 'robots-parser';
import { extractReadableText } from '@appzeto/ai';
import { BOT_NAME, registrableDomain } from '@appzeto/shared';
import type { PageLink, SiteFetcher } from './fetchers';

export interface CrawledPage {
  url: string;
  status: number;
  title: string;
  description?: string;
  text: string;
  html: string;
}

export interface CrawlResult {
  startUrl: string;
  pages: CrawledPage[];
  /** URLs skipped because robots.txt disallows them. */
  disallowed: string[];
  errors: { url: string; error: string }[];
  /** All links seen, including external (social, app stores, aggregators). */
  links: PageLink[];
  robotsAvailable: boolean;
}

/** Link text/path keywords worth visiting for business research, most valuable first. */
const PRIORITY: [RegExp, number][] = [
  [/contact|reach-us|get-in-touch/i, 10],
  [/about|our-story|who-we-are|company/i, 9],
  [/service|solution|what-we-do/i, 8],
  [/product|menu|rooms|catalog|shop|store/i, 8],
  [/order|book|booking|reserve|appointment|delivery/i, 9],
  [/pricing|plans|rates|tariff/i, 7],
  [/career|jobs|hiring|join-us/i, 7],
  [/team|leadership|founder|management/i, 7],
  [/location|branches|outlets|stores/i, 6],
  [/app|download/i, 6],
  [/blog|news|press/i, 3],
];
const SKIP = /\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?|pptx?|mp4|mp3)(\?|$)|\/(wp-admin|login|signin|cart|checkout|account|privacy|terms|cookie)/i;

export function linkPriority(link: PageLink): number {
  const hay = `${link.href} ${link.text}`;
  return PRIORITY.reduce((s, [re, w]) => (re.test(hay) ? Math.max(s, w) : s), 0);
}

const canonical = (url: string) => {
  const u = new URL(url);
  u.hash = '';
  u.search = '';
  return u.toString().replace(/\/$/, '');
};

export interface CrawlOptions {
  maxPages: number;
  /** Characters of readable text kept per page. */
  maxTextPerPage?: number;
}

/**
 * Deterministic crawl of one company website: homepage first, then the most relevant
 * same-site pages by link heuristics. Obeys robots.txt (when robots.txt cannot be read
 * because of a server error, nothing is crawled). No AI decides where to navigate.
 */
export async function crawlSite(fetcher: SiteFetcher, startUrl: string, opts: CrawlOptions): Promise<CrawlResult> {
  const start = new URL(startUrl);
  const siteDomain = registrableDomain(start.hostname);
  const result: CrawlResult = { startUrl, pages: [], disallowed: [], errors: [], links: [], robotsAvailable: false };

  let robots: ReturnType<typeof robotsParser> | null = null;
  try {
    const body = await fetcher.robotsTxt(start.origin);
    result.robotsAvailable = body !== null;
    robots = robotsParser(`${start.origin}/robots.txt`, body ?? '');
  } catch (err) {
    result.errors.push({ url: `${start.origin}/robots.txt`, error: `robots.txt unavailable, not crawling: ${(err as Error).message}` });
    return result;
  }
  const allowed = (url: string) => robots?.isAllowed(url, BOT_NAME) !== false;

  const visited = new Set<string>();
  const queue: { url: string; priority: number }[] = [{ url: start.toString(), priority: 100 }];
  const seenLinks = new Map<string, PageLink>();

  while (queue.length && result.pages.length < opts.maxPages) {
    queue.sort((a, b) => b.priority - a.priority);
    const { url } = queue.shift()!;
    const key = canonical(url);
    if (visited.has(key)) continue;
    visited.add(key);
    if (!allowed(url)) {
      result.disallowed.push(url);
      continue;
    }

    try {
      const snap = await fetcher.open(url);
      for (const l of snap.links) seenLinks.set(l.href, l);
      if (snap.status >= 400) {
        result.errors.push({ url, error: `HTTP ${snap.status}` });
        continue;
      }
      // A redirect off-site (e.g. to a marketplace) is recorded but not followed further.
      if (registrableDomain(new URL(snap.finalUrl).hostname) !== siteDomain) {
        result.errors.push({ url, error: `Redirected off-site to ${snap.finalUrl}` });
        continue;
      }
      const extracted = extractReadableText(snap.html);
      result.pages.push({
        url: snap.finalUrl,
        status: snap.status,
        title: extracted.title,
        description: extracted.description,
        text: extracted.text.slice(0, opts.maxTextPerPage ?? 6_000),
        html: snap.html,
      });
      for (const link of snap.links) {
        if (!/^https?:/i.test(link.href) || SKIP.test(link.href)) continue;
        if (registrableDomain(new URL(link.href).hostname) !== siteDomain) continue;
        const k = canonical(link.href);
        if (visited.has(k)) continue;
        const s = linkPriority(link);
        if (s > 0 || result.pages.length < 2) queue.push({ url: link.href, priority: s });
      }
    } catch (err) {
      result.errors.push({ url, error: (err as Error).message.split('\n')[0]!.slice(0, 300) });
    }
  }
  result.links = [...seenLinks.values()];
  return result;
}

/** Deterministic technology / channel indicators from HTML and links (no AI). */
export function detectTechIndicators(pages: CrawledPage[], links: PageLink[]) {
  const html = pages.map((p) => p.html).join('\n');
  const $ = cheerio.load(pages[0]?.html ?? '');
  const has = (re: RegExp) => re.test(html);
  const linkTo = (re: RegExp) => links.filter((l) => re.test(l.href)).map((l) => l.href);

  return {
    generator: $('meta[name="generator"]').attr('content') ?? null,
    platforms: [
      has(/wp-content|wp-includes/i) && 'WordPress',
      has(/cdn\.shopify\.com|Shopify\.theme/i) && 'Shopify',
      has(/static\.wixstatic\.com|wix\.com/i) && 'Wix',
      has(/squarespace\.com/i) && 'Squarespace',
      has(/\/_next\/|__NEXT_DATA__/) && 'Next.js',
      has(/data-reactroot|react-dom/i) && 'React',
      has(/ng-version=/) && 'Angular',
      has(/webflow\.com/i) && 'Webflow',
    ].filter(Boolean) as string[],
    analytics: [
      has(/googletagmanager\.com|gtag\(/) && 'Google Analytics/Tag Manager',
      has(/connect\.facebook\.net|fbq\(/) && 'Meta Pixel',
      has(/hotjar\.com/i) && 'Hotjar',
    ].filter(Boolean) as string[],
    payments: [has(/checkout\.razorpay\.com|razorpay/i) && 'Razorpay', has(/js\.stripe\.com/i) && 'Stripe', has(/paytm/i) && 'Paytm'].filter(Boolean) as string[],
    chat: [linkTo(/wa\.me|api\.whatsapp\.com/i).length && 'WhatsApp link', has(/tawk\.to|intercom|crisp\.chat|zendesk/i) && 'Live chat widget'].filter(Boolean) as string[],
    appStoreLinks: [...new Set(linkTo(/play\.google\.com\/store\/apps|apps\.apple\.com/i))],
    socialLinks: [...new Set(linkTo(/(facebook|instagram|linkedin|x|twitter|youtube)\.com\//i))].slice(0, 10),
    aggregatorLinks: [...new Set(linkTo(/zomato|swiggy|ubereats|doordash|talabat|booking\.com|makemytrip|goibibo|agoda|airbnb|practo|1mg|pharmeasy|urbanclap|urbancompany|justdial/i))],
    https: pages[0] ? pages[0].url.startsWith('https://') : null,
  };
}
