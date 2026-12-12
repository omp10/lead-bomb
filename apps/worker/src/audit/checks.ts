import { extractContacts } from '@appzeto/shared';
import type { PageMeasurement } from './measure';

export type Category =
  | 'PERFORMANCE' | 'SEO' | 'ACCESSIBILITY' | 'MOBILE' | 'UX_DESIGN' | 'CONVERSION' | 'CONTACT'
  | 'BOOKING_ORDERING' | 'ECOMMERCE' | 'SECURITY_BASICS' | 'CONTENT' | 'TECHNOLOGY' | 'INDUSTRY_FEATURE';
export type Severity = 'INFO' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

/** A finding produced by measurement or direct observation: always basis CONFIRMED. */
export interface MeasuredFinding {
  /** Stable id, used to refer to findings from the AI step and to map offerings. */
  key: string;
  title: string;
  category: Category;
  severity: Severity;
  /** The measured value or observed fact, specific enough to verify. */
  evidence: string;
  sourceUrl: string;
  businessImpact: string;
  recommendation: string;
  confidence: number;
  screenshot?: 'desktop' | 'mobile';
}

export interface SiteExtras {
  /** Result of requesting http://host/ — did it end on https? null = not checked. */
  httpRedirectsToHttps: boolean | null;
  sitemapFound: boolean | null;
  robotsTxtFound: boolean | null;
  brokenLinks: { url: string; status: number | string; foundOn: string }[];
  /** Links to delivery/booking aggregators seen on the site. */
  aggregatorLinks: string[];
  appStoreLinks: string[];
}

const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const kb = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);

/** Core Web Vitals thresholds published by Google (good / poor). */
export const CWV = { lcp: [2500, 4000], cls: [0.1, 0.25], fcp: [1800, 3000], ttfb: [800, 1800], tbt: [200, 600] } as const;

function rate(value: number | null, [good, poor]: readonly [number, number]): 'good' | 'needs-improvement' | 'poor' | null {
  if (value == null) return null;
  return value <= good ? 'good' : value <= poor ? 'needs-improvement' : 'poor';
}

export function rateVitals(m: PageMeasurement) {
  return {
    lcp: rate(m.timing.lcpMs, CWV.lcp),
    cls: rate(m.timing.cls, CWV.cls),
    fcp: rate(m.timing.fcpMs, CWV.fcp),
    ttfb: rate(m.timing.ttfbMs, CWV.ttfb),
    tbt: rate(m.timing.tbtMs, CWV.tbt),
  };
}

const conditionsText = (m: PageMeasurement) =>
  m.device === 'mobile'
    ? `mobile lab test (${m.conditions.cpuSlowdown}x CPU slowdown, ${m.conditions.network === 'none' ? 'unthrottled network' : m.conditions.network})`
    : 'desktop lab test';

/** Performance findings from one measurement (run on mobile and desktop home pages). */
function performanceChecks(m: PageMeasurement): MeasuredFinding[] {
  const out: MeasuredFinding[] = [];
  const v = rateVitals(m);
  const dev = m.device;
  if (v.lcp && v.lcp !== 'good') {
    out.push({
      key: `perf.lcp.${dev}`,
      title: `Main content appears slowly on ${dev} (LCP ${s(m.timing.lcpMs!)})`,
      category: 'PERFORMANCE',
      severity: v.lcp === 'poor' ? (dev === 'mobile' ? 'HIGH' : 'MEDIUM') : 'LOW',
      evidence: `Largest Contentful Paint ${s(m.timing.lcpMs!)} in a ${conditionsText(m)}. Google's "good" threshold is 2.5 s.`,
      sourceUrl: m.finalUrl,
      businessImpact: 'Visitors wait longer before they see the page; slow pages lose visitors and can rank lower in Google.',
      recommendation: 'Compress and correctly size hero images, serve modern formats (WebP/AVIF), defer non-critical scripts, and use caching/CDN.',
      confidence: 0.85,
      screenshot: dev,
    });
  }
  if (v.cls && v.cls !== 'good') {
    out.push({
      key: `perf.cls.${dev}`,
      title: `Page layout jumps while loading on ${dev} (CLS ${m.timing.cls!.toFixed(2)})`,
      category: 'PERFORMANCE',
      severity: v.cls === 'poor' ? 'MEDIUM' : 'LOW',
      evidence: `Cumulative Layout Shift ${m.timing.cls!.toFixed(3)} (good ≤ 0.1). ${m.dom.images.withoutDimensions} images have no width/height.`,
      sourceUrl: m.finalUrl,
      businessImpact: 'Content moving during load causes mis-taps and makes the site feel unpolished.',
      recommendation: 'Set width/height (or aspect-ratio) on images and embeds and reserve space for banners and fonts.',
      confidence: 0.8,
    });
  }
  if (v.tbt === 'poor') {
    out.push({
      key: `perf.tbt.${dev}`,
      title: `Page is unresponsive while scripts run on ${dev}`,
      category: 'PERFORMANCE',
      severity: 'MEDIUM',
      evidence: `About ${Math.round(m.timing.tbtMs!)} ms of main-thread blocking (long tasks over 50 ms) in a ${conditionsText(m)}.`,
      sourceUrl: m.finalUrl,
      businessImpact: 'Taps and clicks respond late, especially on budget phones.',
      recommendation: 'Remove unused JavaScript and plugins, split bundles, and load third-party widgets after the page is interactive.',
      confidence: 0.7,
    });
  }
  if (v.ttfb === 'poor') {
    out.push({
      key: `perf.ttfb.${dev}`,
      title: `Server responds slowly (${s(m.timing.ttfbMs!)} to first byte)`,
      category: 'PERFORMANCE',
      severity: 'MEDIUM',
      evidence: `Time to first byte ${s(m.timing.ttfbMs!)} (good ≤ 0.8 s) on the ${dev} run.`,
      sourceUrl: m.finalUrl,
      businessImpact: 'Every page starts late, which slows the whole site.',
      recommendation: 'Enable page caching, upgrade hosting or use a CDN, and review slow plugins or database queries.',
      confidence: 0.6,
    });
  }
  if (dev === 'mobile' && m.network.totalBytes > 3 * 1024 * 1024) {
    out.push({
      key: 'perf.weight',
      title: `Home page is heavy (${kb(m.network.totalBytes)})`,
      category: 'PERFORMANCE',
      severity: m.network.totalBytes > 6 * 1024 * 1024 ? 'HIGH' : 'MEDIUM',
      evidence: `${kb(m.network.totalBytes)} transferred in ${m.network.requests} requests. Largest: ${m.network.largest.slice(0, 3).map((r) => `${r.url.split('/').pop()?.slice(0, 40) || r.url} (${kb(r.bytes)})`).join(', ')}.`,
      sourceUrl: m.finalUrl,
      businessImpact: 'Large pages are slow on mobile data and cost visitors data.',
      recommendation: 'Compress images and video, remove unused libraries, and lazy-load content below the fold.',
      confidence: 0.9,
    });
  }
  return out;
}

function seoChecks(home: PageMeasurement, extras: SiteExtras): MeasuredFinding[] {
  const d = home.dom;
  const out: MeasuredFinding[] = [];
  const url = home.finalUrl;
  if (!d.title) {
    out.push({ key: 'seo.title.missing', title: 'Home page has no title', category: 'SEO', severity: 'HIGH', evidence: 'The <title> element is empty or missing.', sourceUrl: url, businessImpact: 'Search engines and browser tabs show no meaningful name for the business.', recommendation: 'Add a unique title with the business name, main service and city.', confidence: 0.95 });
  } else if (d.title.length < 15 || d.title.length > 65) {
    out.push({ key: 'seo.title.length', title: `Page title is ${d.title.length < 15 ? 'too short' : 'too long'} (${d.title.length} characters)`, category: 'SEO', severity: 'LOW', evidence: `Title: "${d.title.slice(0, 100)}"`, sourceUrl: url, businessImpact: 'Search results may show a vague or truncated title.', recommendation: 'Keep titles around 30–60 characters: business name, main offering, location.', confidence: 0.8 });
  }
  if (!d.metaDescription) {
    out.push({ key: 'seo.description', title: 'No meta description', category: 'SEO', severity: 'MEDIUM', evidence: 'The home page has no <meta name="description">.', sourceUrl: url, businessImpact: 'Google picks a random text snippet for the search result, which often reads poorly.', recommendation: 'Write a 120–160 character description of what the business offers and where.', confidence: 0.95 });
  }
  if (d.h1.length === 0) {
    out.push({ key: 'seo.h1', title: 'No main heading (H1) on the home page', category: 'SEO', severity: 'LOW', evidence: 'No <h1> element found.', sourceUrl: url, businessImpact: 'Search engines and screen readers get a weaker signal of what the page is about.', recommendation: 'Add one clear H1 describing the business and its main offering.', confidence: 0.9 });
  }
  if (d.robotsMeta && /noindex/i.test(d.robotsMeta)) {
    out.push({ key: 'seo.noindex', title: 'Home page tells search engines not to index it', category: 'SEO', severity: 'CRITICAL', evidence: `<meta name="robots" content="${d.robotsMeta}">`, sourceUrl: url, businessImpact: 'The site can disappear from Google search results.', recommendation: 'Remove "noindex" from the home page unless hiding it is intentional.', confidence: 0.95 });
  }
  if (d.jsonLdTypes.length === 0) {
    out.push({ key: 'seo.schema', title: 'No structured data for search engines', category: 'SEO', severity: 'LOW', evidence: 'No JSON-LD (schema.org) markup found on the home page.', sourceUrl: url, businessImpact: 'Misses rich results such as ratings, opening hours or menus in Google.', recommendation: 'Add LocalBusiness (or Restaurant / Hotel / Pharmacy) schema with address, hours and phone.', confidence: 0.85 });
  }
  if (extras.sitemapFound === false) {
    out.push({ key: 'seo.sitemap', title: 'No sitemap.xml found', category: 'SEO', severity: 'LOW', evidence: '/sitemap.xml returned an error and robots.txt lists no sitemap.', sourceUrl: new URL('/sitemap.xml', url).toString(), businessImpact: 'New or deep pages may be discovered by Google more slowly.', recommendation: 'Generate a sitemap and submit it in Google Search Console.', confidence: 0.7 });
  }
  if (d.ogTags === 0) {
    out.push({ key: 'seo.og', title: 'Links shared on WhatsApp/social show no preview', category: 'SEO', severity: 'LOW', evidence: 'No Open Graph (og:) tags on the home page.', sourceUrl: url, businessImpact: 'Shared links look plain, which lowers clicks from WhatsApp and social media.', recommendation: 'Add og:title, og:description and og:image.', confidence: 0.85 });
  }
  if (!d.lang && !(home.axe ?? []).some((v) => v.id === 'html-has-lang')) {
    out.push({ key: 'a11y.lang', title: 'Page language is not declared', category: 'ACCESSIBILITY', severity: 'LOW', evidence: 'The <html> element has no lang attribute.', sourceUrl: url, businessImpact: 'Screen readers and translation tools may read the page incorrectly.', recommendation: 'Set <html lang="en"> (or the right language).', confidence: 0.9 });
  }
  return out;
}

function mobileChecks(mobile: PageMeasurement): MeasuredFinding[] {
  const d = mobile.dom;
  const out: MeasuredFinding[] = [];
  if (!d.viewport) {
    out.push({ key: 'mobile.viewport', title: 'Site is not set up for mobile screens', category: 'MOBILE', severity: 'HIGH', evidence: 'No <meta name="viewport"> tag: phones render the desktop layout zoomed out.', sourceUrl: mobile.finalUrl, businessImpact: 'Most visitors are on phones; an unscaled page is hard to read and use.', recommendation: 'Make the site responsive and add a viewport meta tag.', confidence: 0.95, screenshot: 'mobile' });
  }
  if (d.horizontalOverflowPx > 8) {
    out.push({ key: 'mobile.overflow', title: 'Page scrolls sideways on phones', category: 'MOBILE', severity: 'MEDIUM', evidence: `Content is ${d.horizontalOverflowPx}px wider than a 390px phone screen.`, sourceUrl: mobile.finalUrl, businessImpact: 'Sideways scrolling makes the site feel broken on mobile.', recommendation: 'Find the over-wide element (often an image, table or fixed-width section) and make it responsive.', confidence: 0.85, screenshot: 'mobile' });
  }
  if (d.smallTapTargets > 10) {
    out.push({ key: 'mobile.tap', title: 'Many buttons and links are too small to tap', category: 'MOBILE', severity: 'LOW', evidence: `${d.smallTapTargets} visible links/buttons are smaller than 24×24 px on a phone.`, sourceUrl: mobile.finalUrl, businessImpact: 'Visitors mis-tap and get frustrated.', recommendation: 'Make tap targets at least 24×24 px (ideally 44×44) with spacing between them.', confidence: 0.75, screenshot: 'mobile' });
  }
  if (d.smallTextNodes > 20) {
    out.push({ key: 'mobile.font', title: 'Text is too small to read on phones', category: 'MOBILE', severity: 'LOW', evidence: `${d.smallTextNodes} visible text elements use a font smaller than 12px.`, sourceUrl: mobile.finalUrl, businessImpact: 'Visitors have to zoom to read.', recommendation: 'Use at least 16px body text on mobile.', confidence: 0.7 });
  }
  return out;
}

function accessibilityChecks(pages: PageMeasurement[]): MeasuredFinding[] {
  const out: MeasuredFinding[] = [];
  const merged = new Map<string, { help: string; impact: string | null; nodes: number; pages: number; url: string; helpUrl: string }>();
  for (const p of pages) {
    for (const v of p.axe ?? []) {
      const m = merged.get(v.id);
      if (m) {
        m.nodes += v.nodes;
        m.pages++;
      } else merged.set(v.id, { help: v.help, impact: v.impact, nodes: v.nodes, pages: 1, url: p.finalUrl, helpUrl: v.helpUrl });
    }
  }
  const sev: Record<string, Severity> = { critical: 'HIGH', serious: 'MEDIUM', moderate: 'LOW', minor: 'INFO' };
  const ranked = [...merged.entries()].sort((a, b) => ['critical', 'serious', 'moderate', 'minor'].indexOf(a[1].impact ?? 'minor') - ['critical', 'serious', 'moderate', 'minor'].indexOf(b[1].impact ?? 'minor'));
  for (const [id, v] of ranked.slice(0, 6)) {
    out.push({
      key: `a11y.${id}`,
      title: `Accessibility: ${v.help}`,
      category: 'ACCESSIBILITY',
      severity: sev[v.impact ?? 'minor'] ?? 'LOW',
      evidence: `axe-core rule "${id}" (${v.impact ?? 'unknown'} impact) failed on ${v.nodes} element(s)${v.pages > 1 ? ` across ${v.pages} pages` : ''}. Reference: ${v.helpUrl}`,
      sourceUrl: v.url,
      businessImpact: 'Some visitors (low vision, screen-reader users, older customers) find the site harder to use.',
      recommendation: `Fix the elements flagged by "${id}" (see the reference for the exact WCAG requirement).`,
      confidence: 0.9,
    });
  }
  return out;
}

function securityChecks(home: PageMeasurement, extras: SiteExtras): MeasuredFinding[] {
  const out: MeasuredFinding[] = [];
  const h = home.headers;
  const https = home.finalUrl.startsWith('https://');
  if (!https) {
    out.push({ key: 'sec.https', title: 'Site does not use HTTPS', category: 'SECURITY_BASICS', severity: 'CRITICAL', evidence: `The home page loads over plain HTTP: ${home.finalUrl}`, sourceUrl: home.finalUrl, businessImpact: 'Browsers mark the site "Not secure", which scares visitors away, especially on forms and payments.', recommendation: 'Install a TLS certificate (free with Let\'s Encrypt) and redirect all traffic to HTTPS.', confidence: 0.95 });
  } else {
    if (extras.httpRedirectsToHttps === false) {
      out.push({ key: 'sec.redirect', title: 'HTTP version does not redirect to HTTPS', category: 'SECURITY_BASICS', severity: 'MEDIUM', evidence: 'Requesting the http:// address did not end on https://.', sourceUrl: home.finalUrl.replace(/^https:/, 'http:'), businessImpact: 'Visitors typing the address may land on the insecure version.', recommendation: 'Add a permanent (301) redirect from HTTP to HTTPS.', confidence: 0.8 });
    }
    if (!h['strict-transport-security']) {
      out.push({ key: 'sec.hsts', title: 'HSTS header not set', category: 'SECURITY_BASICS', severity: 'LOW', evidence: 'No Strict-Transport-Security response header on the home page.', sourceUrl: home.finalUrl, businessImpact: 'Browsers are not told to always use the secure connection.', recommendation: 'Send Strict-Transport-Security: max-age=31536000 once HTTPS works everywhere.', confidence: 0.85 });
    }
    if (home.network.mixedContent.length) {
      out.push({ key: 'sec.mixed', title: 'Secure page loads insecure files', category: 'SECURITY_BASICS', severity: 'MEDIUM', evidence: `HTTP resources on an HTTPS page: ${home.network.mixedContent.slice(0, 3).join(', ')}`, sourceUrl: home.finalUrl, businessImpact: 'Browsers block or warn about these files, which can break images or scripts.', recommendation: 'Load all resources over HTTPS.', confidence: 0.9 });
    }
  }
  if (!h['x-content-type-options'] && !h['content-security-policy']) {
    out.push({ key: 'sec.headers', title: 'Basic browser security headers are missing', category: 'SECURITY_BASICS', severity: 'INFO', evidence: 'No Content-Security-Policy or X-Content-Type-Options headers (passive check of public response headers only).', sourceUrl: home.finalUrl, businessImpact: 'A missing defence layer; not a vulnerability on its own.', recommendation: 'Add standard security headers at the web server or CDN.', confidence: 0.8 });
  }
  return out;
}

function conversionChecks(pages: PageMeasurement[], home: PageMeasurement, mobile: PageMeasurement | undefined, extras: SiteExtras): MeasuredFinding[] {
  const out: MeasuredFinding[] = [];
  const any = (f: (p: PageMeasurement) => boolean) => pages.some(f);
  const hasContactForm = any((p) => p.dom.forms.hasContactFields);
  const hasTel = any((p) => p.dom.telLinks > 0);
  const hasWa = any((p) => p.dom.whatsappLinks > 0);
  const visible = extractContacts(pages.map((p) => p.dom.bodyTextSample).join('\n'));
  const hasVisibleDetails = visible.emails.length > 0 || visible.phones.length > 0;
  if (!hasContactForm && !hasTel && !hasWa && !any((p) => p.dom.mailtoLinks > 0) && hasVisibleDetails) {
    out.push({ key: 'conv.clickable', title: 'Contact details are not clickable', category: 'CONTACT', severity: 'MEDIUM', evidence: `Phone/email shown as plain text (e.g. ${[...visible.phones, ...visible.emails].slice(0, 2).join(', ')}), with no tap-to-call, WhatsApp, email link or contact form on ${pages.length} page(s) checked.`, sourceUrl: home.finalUrl, businessImpact: 'Mobile visitors have to copy the number or address by hand, so fewer of them get in touch.', recommendation: 'Make phone numbers tap-to-call, add a WhatsApp button and a short enquiry form.', confidence: 0.8, screenshot: 'mobile' });
  } else if (!hasContactForm && !hasTel && !hasWa && !any((p) => p.dom.mailtoLinks > 0)) {
    out.push({ key: 'conv.contact', title: 'No direct way to contact the business from the site', category: 'CONTACT', severity: 'HIGH', evidence: `On ${pages.length} page(s) checked: no contact form, no tap-to-call link, no WhatsApp link, no email link.`, sourceUrl: home.finalUrl, businessImpact: 'Interested visitors have to search for a phone number or leave.', recommendation: 'Add a visible contact form plus tap-to-call and WhatsApp buttons.', confidence: 0.8 });
  } else if (!hasTel && !hasWa) {
    out.push({ key: 'conv.tap', title: 'No tap-to-call or WhatsApp button', category: 'CONTACT', severity: 'MEDIUM', evidence: `No tel: or WhatsApp links on ${pages.length} page(s) checked.`, sourceUrl: home.finalUrl, businessImpact: 'Mobile visitors cannot reach the business in one tap.', recommendation: 'Add a sticky call / WhatsApp button on mobile.', confidence: 0.8, screenshot: 'mobile' });
  }
  if (!(mobile ?? home).dom.ctaAboveFold) {
    out.push({ key: 'conv.cta', title: 'No clear call to action at the top of the page', category: 'CONVERSION', severity: 'MEDIUM', evidence: `No "book / order / contact / get a quote"-style button visible in the first screen on ${mobile ? 'mobile' : 'desktop'}. CTAs found lower down: ${home.dom.ctaTexts.slice(0, 4).join(', ') || 'none'}.`, sourceUrl: home.finalUrl, businessImpact: 'Visitors are not guided to the next step, so fewer become enquiries or orders.', recommendation: 'Put one primary action (Order now, Book a table, Get a quote) in the first screen.', confidence: 0.7, screenshot: mobile ? 'mobile' : 'desktop' });
  }
  if (extras.aggregatorLinks.length) {
    const platforms = [...new Set(extras.aggregatorLinks.map((l) => new URL(l).hostname.replace(/^www\./, '').split('.')[0]))];
    const ownOrdering = any((p) => p.dom.ctaTexts.some((t) => /order|book|reserve/i.test(t)) && p.dom.forms.count > 0);
    if (!ownOrdering) {
      out.push({ key: 'order.aggregators', title: `Orders/bookings go through ${platforms.join(', ')} instead of the business's own channel`, category: 'BOOKING_ORDERING', severity: 'MEDIUM', evidence: `The site links to ${platforms.join(', ')} for ordering/booking and no own order or booking form was found on the pages checked.`, sourceUrl: home.finalUrl, businessImpact: 'Every order or booking pays the platform commission, and the customer relationship and data stay with the platform.', recommendation: 'Offer direct online ordering/booking (website or app) alongside the platforms to win repeat customers commission-free.', confidence: 0.75 });
    }
  }
  if (!extras.appStoreLinks.length) {
    out.push({ key: 'tech.noapp', title: 'No mobile app linked from the website', category: 'TECHNOLOGY', severity: 'INFO', evidence: 'No Google Play or App Store links found on the pages checked.', sourceUrl: home.finalUrl, businessImpact: 'Observation only: repeat customers have no app channel (relevant for ordering, booking or loyalty businesses).', recommendation: 'Consider whether an app would serve repeat customers better than the website alone.', confidence: 0.6 });
  }
  return out;
}

function technologyAndContentChecks(home: PageMeasurement, extras: SiteExtras): MeasuredFinding[] {
  const out: MeasuredFinding[] = [];
  const d = home.dom;
  if (d.jqueryVersion && /^(1\.|2\.|3\.[0-4]\.)/.test(d.jqueryVersion)) {
    out.push({ key: 'tech.jquery', title: `Outdated JavaScript library (jQuery ${d.jqueryVersion})`, category: 'TECHNOLOGY', severity: 'LOW', evidence: `window.jQuery reports version ${d.jqueryVersion}; versions before 3.5 have published security advisories.`, sourceUrl: home.finalUrl, businessImpact: 'Old libraries indicate the site is not maintained and may carry known issues.', recommendation: 'Update jQuery and plugins, or remove jQuery if no longer needed.', confidence: 0.85 });
  }
  if (d.generator && /wordpress\s*([0-9.]+)/i.test(d.generator)) {
    out.push({ key: 'tech.generator', title: 'Site reveals its CMS version publicly', category: 'TECHNOLOGY', severity: 'INFO', evidence: `<meta name="generator" content="${d.generator}">`, sourceUrl: home.finalUrl, businessImpact: 'Minor: makes it easier to target the site if the CMS is out of date.', recommendation: 'Keep the CMS updated and hide the generator tag.', confidence: 0.8 });
  }
  const year = new Date().getUTCFullYear();
  if (d.copyrightYear && d.copyrightYear < year - 2) {
    out.push({ key: 'content.stale', title: `Footer says © ${d.copyrightYear}: the site looks unmaintained`, category: 'CONTENT', severity: 'LOW', evidence: `Latest copyright year on the home page is ${d.copyrightYear}.`, sourceUrl: home.finalUrl, businessImpact: 'An old date makes visitors wonder whether the business is still active.', recommendation: 'Update the footer and review outdated content, offers and photos.', confidence: 0.7 });
  }
  if (d.wordCount < 120) {
    out.push({ key: 'content.thin', title: 'Very little text on the home page', category: 'CONTENT', severity: 'LOW', evidence: `About ${d.wordCount} words of visible text.`, sourceUrl: home.finalUrl, businessImpact: 'Search engines and visitors get little information about what the business offers.', recommendation: 'Describe services, locations and what makes the business different.', confidence: 0.7 });
  }
  if (extras.brokenLinks.length) {
    out.push({ key: 'content.broken', title: `${extras.brokenLinks.length} broken link(s) on the site`, category: 'CONTENT', severity: extras.brokenLinks.length >= 3 ? 'MEDIUM' : 'LOW', evidence: extras.brokenLinks.slice(0, 5).map((b) => `${b.url} → ${b.status} (on ${b.foundOn})`).join('; '), sourceUrl: extras.brokenLinks[0]!.foundOn, businessImpact: 'Visitors hit dead ends, and search engines see a poorly maintained site.', recommendation: 'Fix or remove the broken links and set up redirects for moved pages.', confidence: 0.85 });
  }
  if (!d.hasFavicon) {
    out.push({ key: 'ux.favicon', title: 'No site icon (favicon)', category: 'UX_DESIGN', severity: 'INFO', evidence: 'No <link rel="icon"> on the home page.', sourceUrl: home.finalUrl, businessImpact: 'Browser tabs and bookmarks show a generic icon.', recommendation: 'Add a favicon with the brand logo.', confidence: 0.8 });
  }
  return out;
}

/**
 * All deterministic checks. `pages[0]` must be the desktop home page; `mobile` is the
 * mobile measurement of the same home page.
 */
export function runChecks(pages: PageMeasurement[], mobile: PageMeasurement | undefined, extras: SiteExtras): MeasuredFinding[] {
  const home = pages[0]!;
  const findings = [
    ...(mobile ? performanceChecks(mobile) : []),
    ...performanceChecks(home),
    ...seoChecks(home, extras),
    ...(mobile ? mobileChecks(mobile) : []),
    ...accessibilityChecks(pages),
    ...securityChecks(home, extras),
    ...conversionChecks(pages, home, mobile, extras),
    ...technologyAndContentChecks(home, extras),
  ];
  // Desktop and mobile can report the same server-side problem: keep one.
  const seen = new Set<string>();
  return findings.filter((f) => {
    const k = f.key.replace(/\.(desktop|mobile)$/, '') === 'perf.ttfb' ? 'perf.ttfb' : f.key;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const PENALTY: Record<Severity, number> = { CRITICAL: 35, HIGH: 20, MEDIUM: 10, LOW: 4, INFO: 0 };

/** Simple, explainable 0–100 score per area (100 minus penalties). Not a Lighthouse score. */
export function categoryScores(findings: { category: Category; severity: Severity }[]) {
  const areas: Record<string, Category[]> = {
    performance: ['PERFORMANCE'],
    seo: ['SEO'],
    accessibility: ['ACCESSIBILITY'],
    mobile: ['MOBILE'],
    conversion: ['CONVERSION', 'CONTACT', 'BOOKING_ORDERING', 'ECOMMERCE'],
    security: ['SECURITY_BASICS'],
  };
  return Object.fromEntries(
    Object.entries(areas).map(([area, cats]) => [
      area,
      Math.max(0, 100 - findings.filter((f) => cats.includes(f.category)).reduce((s, f) => s + PENALTY[f.severity], 0)),
    ]),
  ) as Record<keyof typeof areas, number>;
}
