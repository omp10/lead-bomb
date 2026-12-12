/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { readFileSync } from 'node:fs';
import type { BrowserContext, CDPSession } from 'playwright';

/** Everything measured on one page load. Plain data: the checks never touch the browser. */
export interface PageMeasurement {
  url: string;
  finalUrl: string;
  device: 'desktop' | 'mobile';
  status: number;
  /** Response headers of the main document (lower-case names). */
  headers: Record<string, string>;
  redirectChain: string[];
  timing: {
    ttfbMs: number | null;
    fcpMs: number | null;
    lcpMs: number | null;
    cls: number | null;
    /** Sum of long-task time over 50 ms (approximates Total Blocking Time). */
    tbtMs: number | null;
    domContentLoadedMs: number | null;
    loadMs: number | null;
  };
  network: {
    requests: number;
    totalBytes: number;
    byType: Record<string, { count: number; bytes: number }>;
    largest: { url: string; type: string; bytes: number }[];
    failed: { url: string; error: string }[];
    mixedContent: string[];
    thirdPartyHosts: string[];
  };
  dom: DomFacts;
  axe: AxeViolation[] | null;
  screenshot?: Buffer;
  /** Viewport-only screenshot (what a visitor sees first); used for AI vision. */
  firstScreen?: Buffer;
  conditions: { cpuSlowdown: number; network: string };
}

export interface DomFacts {
  title: string;
  metaDescription: string | null;
  lang: string | null;
  viewport: string | null;
  canonical: string | null;
  robotsMeta: string | null;
  h1: string[];
  headingCount: number;
  ogTags: number;
  jsonLdTypes: string[];
  images: { total: number; missingAlt: number; withoutDimensions: number; legacyFormat: number; lazy: number };
  links: { href: string; text: string }[];
  telLinks: number;
  mailtoLinks: number;
  whatsappLinks: number;
  forms: { count: number; hasContactFields: boolean; hasSearch: boolean };
  ctaTexts: string[];
  ctaAboveFold: boolean;
  horizontalOverflowPx: number;
  smallTapTargets: number;
  smallTextNodes: number;
  renderBlockingScripts: number;
  stylesheets: number;
  generator: string | null;
  jqueryVersion: string | null;
  copyrightYear: number | null;
  wordCount: number;
  hasFavicon: boolean;
  bodyTextSample: string;
}

export interface AxeViolation {
  id: string;
  impact: 'minor' | 'moderate' | 'serious' | 'critical' | null;
  help: string;
  helpUrl: string;
  nodes: number;
  sample: string[];
}

const NETWORK_PROFILES = {
  none: null,
  // Comparable to common lab settings: RTT, download and upload in bytes per second.
  fast4g: { latency: 40, downloadThroughput: (10 * 1024 * 1024) / 8, uploadThroughput: (4 * 1024 * 1024) / 8 },
  slow4g: { latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 },
} as const;

let axeSource: string | undefined;
function getAxeSource() {
  axeSource ??= readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
  return axeSource;
}

/** Installed before any page script runs: buffers paint, layout-shift and long-task entries. */
const PERF_INIT = `(() => {
  const s = (window.__appzetoPerf = { lcp: null, cls: 0, tbt: 0, fcp: null });
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) s.lcp = e.renderTime || e.loadTime || e.startTime; })
      .observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) s.cls += e.value; })
      .observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) s.tbt += Math.max(0, e.duration - 50); })
      .observe({ type: 'longtask', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') s.fcp = e.startTime; })
      .observe({ type: 'paint', buffered: true });
  } catch {}
})();`;

export interface MeasureOptions {
  device: 'desktop' | 'mobile';
  timeoutMs: number;
  cpuSlowdown?: number;
  network?: keyof typeof NETWORK_PROFILES;
  runAxe?: boolean;
  screenshot?: { maxHeight: number } | false;
}

/**
 * Loads one page in the (already guarded) context and measures it. Only passive
 * observation: it reads what any visitor's browser receives. Nothing is submitted.
 */
export async function measurePage(context: BrowserContext, url: string, opts: MeasureOptions): Promise<PageMeasurement> {
  const page = await context.newPage();
  await page.addInitScript(PERF_INIT);
  const pageHost = new URL(url).hostname;

  let cdp: CDPSession | undefined;
  const conditions = { cpuSlowdown: 1, network: 'none' as string };
  const sizes = new Map<string, { url: string; type: string; bytes: number }>();
  const failed: { url: string; error: string }[] = [];
  try {
    cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    cdp.on('Network.responseReceived', (e) => sizes.set(e.requestId, { url: e.response.url, type: e.type ?? 'Other', bytes: 0 }));
    cdp.on('Network.loadingFinished', (e) => {
      const s = sizes.get(e.requestId);
      if (s) s.bytes = e.encodedDataLength;
    });
    if (opts.cpuSlowdown && opts.cpuSlowdown > 1) {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: opts.cpuSlowdown });
      conditions.cpuSlowdown = opts.cpuSlowdown;
    }
    const net = opts.network ? NETWORK_PROFILES[opts.network] : null;
    if (net) {
      await cdp.send('Network.emulateNetworkConditions', { offline: false, ...net });
      conditions.network = opts.network!;
    }
  } catch {
    // Not Chromium: measurements still work, without throttling and byte counts.
  }
  page.on('requestfailed', (r) => {
    const err = r.failure()?.errorText ?? 'failed';
    if (err !== 'net::ERR_BLOCKED_BY_CLIENT' && err !== 'net::ERR_ABORTED') failed.push({ url: r.url(), error: err });
  });

  try {
    const response = await page.goto(url, { waitUntil: 'load', timeout: opts.timeoutMs });
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);

    const redirectChain: string[] = [];
    for (let r = response?.request().redirectedFrom(); r; r = r.redirectedFrom()) redirectChain.unshift(r.url());

    const perf = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      const s = (window as unknown as { __appzetoPerf: { lcp: number | null; cls: number; tbt: number; fcp: number | null } }).__appzetoPerf;
      return {
        ttfbMs: nav ? nav.responseStart - nav.startTime : null,
        domContentLoadedMs: nav ? nav.domContentLoadedEventEnd - nav.startTime : null,
        loadMs: nav ? nav.loadEventEnd - nav.startTime : null,
        lcpMs: s?.lcp ?? null,
        fcpMs: s?.fcp ?? null,
        cls: s ? s.cls : null,
        tbtMs: s ? s.tbt : null,
      };
    });

    const dom = await page.evaluate(collectDomFacts);

    let axe: AxeViolation[] | null = null;
    if (opts.runAxe) {
      try {
        // evaluate() runs through DevTools, so it works even when the site's CSP forbids inline scripts.
        await page.evaluate(getAxeSource());
        axe = await page.evaluate(async () => {
          const w = window as unknown as { axe: { run: (ctx: Document, o: object) => Promise<{ violations: Array<{ id: string; impact: AxeViolation['impact']; help: string; helpUrl: string; nodes: Array<{ target: unknown[] }> }> }> } };
          const res = await w.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] }, resultTypes: ['violations'] });
          return res.violations.map((v) => ({
            id: v.id,
            impact: v.impact,
            help: v.help,
            helpUrl: v.helpUrl,
            nodes: v.nodes.length,
            sample: v.nodes.slice(0, 3).map((n) => String(n.target.join(' '))).map((t) => t.slice(0, 120)),
          }));
        });
      } catch {
        axe = null;
      }
    }

    let screenshot: Buffer | undefined;
    let firstScreen: Buffer | undefined;
    if (opts.screenshot) {
      await page.evaluate(() => window.scrollTo(0, 0));
      firstScreen = await page.screenshot({ type: 'jpeg', quality: 70, animations: 'disabled' });
      const fullHeight = await page.evaluate(() => document.documentElement.scrollHeight);
      const vp = page.viewportSize()!;
      screenshot = await page.screenshot({
        type: 'jpeg',
        quality: 60,
        fullPage: true,
        clip: { x: 0, y: 0, width: vp.width, height: Math.min(fullHeight, opts.screenshot.maxHeight) },
        animations: 'disabled',
      });
    }

    const resources = [...sizes.values()];
    const byType: PageMeasurement['network']['byType'] = {};
    for (const r of resources) {
      const t = (byType[r.type] ??= { count: 0, bytes: 0 });
      t.count++;
      t.bytes += r.bytes;
    }
    const isHttps = page.url().startsWith('https://');
    const hostOf = (u: string) => {
      try {
        return new URL(u).hostname;
      } catch {
        return '';
      }
    };

    return {
      url,
      finalUrl: page.url(),
      device: opts.device,
      status: response?.status() ?? 0,
      headers: response ? await response.allHeaders() : {},
      redirectChain,
      timing: perf,
      network: {
        requests: resources.length,
        totalBytes: resources.reduce((s, r) => s + r.bytes, 0),
        byType,
        largest: [...resources].sort((a, b) => b.bytes - a.bytes).slice(0, 8),
        failed: failed.slice(0, 20),
        mixedContent: isHttps ? resources.filter((r) => r.url.startsWith('http://')).map((r) => r.url).slice(0, 10) : [],
        thirdPartyHosts: [...new Set(resources.map((r) => hostOf(r.url)).filter((h) => h && !h.endsWith(pageHost.replace(/^www\./, ''))))].slice(0, 30),
      },
      dom,
      axe,
      screenshot,
      firstScreen,
      conditions,
    };
  } finally {
    await cdp?.detach().catch(() => undefined);
    await page.close().catch(() => undefined);
  }
}

/** Runs in the page. Must be self-contained (no closures over Node values). */
function collectDomFacts(): DomFacts {
  const meta = (sel: string) => document.querySelector<HTMLMetaElement>(sel)?.content?.trim() || null;
  const text = (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim();
  const imgs = [...document.images];
  const anchors = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')];
  const ctaRe = /\b(book|order|buy|shop|get (a )?quote|contact us|call now|reserve|enquire|inquire|sign up|get started|download|whatsapp)\b/i;
  const clickables = [...document.querySelectorAll<HTMLElement>('a, button, input[type=submit], [role=button]')];
  const ctas = clickables.filter((el) => ctaRe.test((el.innerText || (el as HTMLInputElement).value || '').trim()));
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const smallTargets = clickables.filter((el) => {
    if (!visible(el)) return false;
    const r = el.getBoundingClientRect();
    return r.width < 24 || r.height < 24;
  }).length;
  let smallText = 0;
  const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(), i = 0; n && i < 3000; n = walker.nextNode(), i++) {
    if (!n.textContent?.trim() || !n.parentElement) continue;
    const size = parseFloat(getComputedStyle(n.parentElement).fontSize);
    if (size && size < 12 && visible(n.parentElement)) smallText++;
  }
  const inputs = [...document.querySelectorAll('input, textarea')].map((i) => `${i.getAttribute('name') ?? ''} ${i.getAttribute('type') ?? ''} ${i.getAttribute('placeholder') ?? ''}`.toLowerCase());
  const jsonLdTypes: string[] = [];
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const data = JSON.parse(s.textContent ?? '');
      for (const item of Array.isArray(data) ? data : data['@graph'] ?? [data]) if (item?.['@type']) jsonLdTypes.push(String(item['@type']));
    } catch {
      /* invalid JSON-LD is itself a finding, counted as no type */
    }
  }
  const years = [...text.matchAll(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?(\d{4})/gi)].map((m) => Number(m[1]));
  const jq = (window as unknown as { jQuery?: { fn?: { jquery?: string } } }).jQuery?.fn?.jquery ?? null;

  return {
    title: document.title.trim(),
    metaDescription: meta('meta[name="description" i]'),
    lang: document.documentElement.getAttribute('lang'),
    viewport: meta('meta[name="viewport" i]'),
    canonical: document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href ?? null,
    robotsMeta: meta('meta[name="robots" i]'),
    h1: [...document.querySelectorAll('h1')].map((h) => (h as HTMLElement).innerText.trim()).filter(Boolean).slice(0, 5),
    headingCount: document.querySelectorAll('h1,h2,h3').length,
    ogTags: document.querySelectorAll('meta[property^="og:"]').length,
    jsonLdTypes,
    images: {
      total: imgs.length,
      missingAlt: imgs.filter((i) => !i.hasAttribute('alt')).length,
      withoutDimensions: imgs.filter((i) => !i.getAttribute('width') || !i.getAttribute('height')).length,
      legacyFormat: imgs.filter((i) => /\.(jpe?g|png|gif|bmp)(\?|$)/i.test(i.currentSrc || i.src) && i.naturalWidth > 400).length,
      lazy: imgs.filter((i) => i.loading === 'lazy').length,
    },
    links: anchors.slice(0, 300).map((a) => ({ href: a.href, text: (a.innerText || a.getAttribute('aria-label') || '').trim().slice(0, 80) })),
    telLinks: anchors.filter((a) => a.href.startsWith('tel:')).length,
    mailtoLinks: anchors.filter((a) => a.href.startsWith('mailto:')).length,
    whatsappLinks: anchors.filter((a) => /wa\.me|api\.whatsapp\.com|whatsapp:\/\//i.test(a.href)).length,
    forms: {
      count: document.forms.length,
      hasContactFields: inputs.some((i) => /email|phone|mobile|message|name/.test(i)),
      hasSearch: inputs.some((i) => /search|query/.test(i)),
    },
    ctaTexts: [...new Set(ctas.map((c) => (c.innerText || (c as HTMLInputElement).value || '').trim().slice(0, 40)))].slice(0, 10),
    ctaAboveFold: ctas.some((c) => visible(c) && c.getBoundingClientRect().top < window.innerHeight),
    horizontalOverflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    smallTapTargets: smallTargets,
    smallTextNodes: smallText,
    renderBlockingScripts: document.querySelectorAll('head script[src]:not([async]):not([defer]):not([type="module"])').length,
    stylesheets: document.querySelectorAll('link[rel="stylesheet"]').length,
    generator: meta('meta[name="generator" i]'),
    jqueryVersion: jq,
    copyrightYear: years.length ? Math.max(...years) : null,
    wordCount: text ? text.split(' ').length : 0,
    hasFavicon: Boolean(document.querySelector('link[rel~="icon"]')),
    bodyTextSample: text.slice(0, 3000),
  };
}
