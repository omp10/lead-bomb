import { describe, expect, it } from 'vitest';
import { categoryScores, runChecks, type SiteExtras } from './checks';
import { defaultOfferingSlug } from './interpret';
import type { DomFacts, PageMeasurement } from './measure';
import { renderReportHtml } from './report';

function dom(over: Partial<DomFacts> = {}): DomFacts {
  return {
    title: 'Spice Route Kitchen | Malwa food in Indore',
    metaDescription: 'Authentic Malwa cuisine at three outlets in Indore.',
    lang: 'en',
    viewport: 'width=device-width, initial-scale=1',
    canonical: null,
    robotsMeta: null,
    h1: ['Spice Route Kitchen'],
    headingCount: 4,
    ogTags: 3,
    jsonLdTypes: ['Restaurant'],
    images: { total: 5, missingAlt: 0, withoutDimensions: 0, legacyFormat: 0, lazy: 3 },
    links: [],
    telLinks: 1,
    mailtoLinks: 1,
    whatsappLinks: 1,
    forms: { count: 1, hasContactFields: true, hasSearch: false },
    ctaTexts: ['Order now'],
    ctaAboveFold: true,
    horizontalOverflowPx: 0,
    smallTapTargets: 0,
    smallTextNodes: 0,
    renderBlockingScripts: 0,
    stylesheets: 2,
    generator: null,
    jqueryVersion: null,
    copyrightYear: new Date().getUTCFullYear(),
    wordCount: 600,
    hasFavicon: true,
    bodyTextSample: '',
    ...over,
  };
}

function page(over: Partial<PageMeasurement> & { dom?: DomFacts } = {}): PageMeasurement {
  return {
    url: 'https://example.com/',
    finalUrl: 'https://example.com/',
    device: 'desktop',
    status: 200,
    headers: { 'strict-transport-security': 'max-age=31536000', 'x-content-type-options': 'nosniff' },
    redirectChain: [],
    timing: { ttfbMs: 200, fcpMs: 900, lcpMs: 1500, cls: 0.02, tbtMs: 50, domContentLoadedMs: 800, loadMs: 1200 },
    network: { requests: 30, totalBytes: 900_000, byType: {}, largest: [], failed: [], mixedContent: [], thirdPartyHosts: [] },
    axe: [],
    conditions: { cpuSlowdown: 1, network: 'none' },
    ...over,
    dom: over.dom ?? dom(),
  };
}

const goodExtras: SiteExtras = { httpRedirectsToHttps: true, sitemapFound: true, robotsTxtFound: true, brokenLinks: [], aggregatorLinks: [], appStoreLinks: ['https://play.google.com/store/apps/details?id=x'] };

describe('runChecks', () => {
  it('a healthy site produces no findings', () => {
    const mobile = page({ device: 'mobile', conditions: { cpuSlowdown: 4, network: 'slow4g' } });
    expect(runChecks([page()], mobile, goodExtras)).toEqual([]);
  });

  it('flags slow mobile LCP as HIGH with the measured value and conditions', () => {
    const mobile = page({ device: 'mobile', timing: { ...page().timing, lcpMs: 6200 }, conditions: { cpuSlowdown: 4, network: 'slow4g' } });
    const f = runChecks([page()], mobile, goodExtras).find((x) => x.key === 'perf.lcp.mobile')!;
    expect(f.severity).toBe('HIGH');
    expect(f.evidence).toContain('6.2 s');
    expect(f.evidence).toContain('4x CPU slowdown');
  });

  it('reports a slow server once, not for desktop and mobile', () => {
    const slow = { ...page().timing, ttfbMs: 2500 };
    const findings = runChecks([page({ timing: slow })], page({ device: 'mobile', timing: slow }), goodExtras);
    expect(findings.filter((f) => f.key.startsWith('perf.ttfb'))).toHaveLength(1);
  });

  it('finds SEO, mobile, security and contact gaps', () => {
    const bad = dom({ title: '', metaDescription: null, h1: [], viewport: null, jsonLdTypes: [], ogTags: 0, telLinks: 0, whatsappLinks: 0, mailtoLinks: 0, forms: { count: 0, hasContactFields: false, hasSearch: false }, ctaAboveFold: false, lang: null, horizontalOverflowPx: 300 });
    const home = page({ finalUrl: 'http://example.com/', headers: {}, dom: bad });
    const mobile = page({ device: 'mobile', finalUrl: 'http://example.com/', headers: {}, dom: bad });
    const keys = runChecks([home], mobile, { ...goodExtras, sitemapFound: false, httpRedirectsToHttps: null }).map((f) => f.key);
    expect(keys).toEqual(expect.arrayContaining(['seo.title.missing', 'seo.description', 'seo.h1', 'mobile.viewport', 'mobile.overflow', 'sec.https', 'conv.contact', 'conv.cta', 'seo.sitemap', 'a11y.lang']));
    // Not https at all: no separate HSTS/redirect findings.
    expect(keys).not.toContain('sec.hsts');
  });

  it('plain-text contact details give a softer "not clickable" finding, not "no way to contact"', () => {
    const d = dom({ telLinks: 0, whatsappLinks: 0, mailtoLinks: 0, forms: { count: 0, hasContactFields: false, hasSearch: false }, bodyTextSample: 'Call us on +91 98260 12345 or write to hello@shop.example' });
    const keys = runChecks([page({ dom: d })], undefined, goodExtras).map((f) => f.key);
    expect(keys).toContain('conv.clickable');
    expect(keys).not.toContain('conv.contact');
  });

  it('noindex is critical', () => {
    const f = runChecks([page({ dom: dom({ robotsMeta: 'noindex, nofollow' }) })], undefined, goodExtras);
    expect(f.find((x) => x.key === 'seo.noindex')?.severity).toBe('CRITICAL');
  });

  it('detects aggregator-only ordering and maps it to the right product', () => {
    const home = page({ dom: dom({ ctaTexts: ['Contact us'], forms: { count: 0, hasContactFields: false, hasSearch: false } }) });
    const extras = { ...goodExtras, aggregatorLinks: ['https://www.zomato.com/indore/x', 'https://www.swiggy.com/x'] };
    const f = runChecks([home], undefined, extras).find((x) => x.key === 'order.aggregators')!;
    expect(f.title).toContain('zomato');
    expect(defaultOfferingSlug(f, extras.aggregatorLinks, null)).toBe('appzeto-food');
    expect(defaultOfferingSlug(f, ['https://www.booking.com/hotel/x'], null)).toBe('appzeto-hotels');
  });

  it('merges axe violations across pages and ranks by impact', () => {
    const v = (id: string, impact: 'critical' | 'minor', nodes: number) => ({ id, impact, help: id, helpUrl: 'https://dequeuniversity.com/rules/axe/' + id, nodes, sample: [] });
    const a = page({ axe: [v('image-alt', 'critical', 3), v('region', 'minor', 1)] });
    const b = page({ finalUrl: 'https://example.com/contact', axe: [v('image-alt', 'critical', 2)] });
    const f = runChecks([a, b], undefined, goodExtras).filter((x) => x.category === 'ACCESSIBILITY');
    expect(f[0]!.key).toBe('a11y.image-alt');
    expect(f[0]!.evidence).toContain('5 element(s)');
    expect(f[0]!.severity).toBe('HIGH');
  });

  it('flags old jQuery, stale footer and broken links', () => {
    const home = page({ dom: dom({ jqueryVersion: '1.12.4', copyrightYear: 2018 }) });
    const keys = runChecks([home], undefined, { ...goodExtras, brokenLinks: [{ url: 'https://example.com/old', status: 404, foundOn: 'https://example.com/' }] }).map((f) => f.key);
    expect(keys).toEqual(expect.arrayContaining(['tech.jquery', 'content.stale', 'content.broken']));
  });
});

describe('categoryScores', () => {
  it('subtracts penalties per area and never goes below 0', () => {
    const s = categoryScores([
      { category: 'SEO', severity: 'HIGH' },
      { category: 'SEO', severity: 'LOW' },
      { category: 'SECURITY_BASICS', severity: 'CRITICAL' },
      { category: 'SECURITY_BASICS', severity: 'CRITICAL' },
      { category: 'SECURITY_BASICS', severity: 'CRITICAL' },
    ]);
    expect(s.seo).toBe(76);
    expect(s.security).toBe(0);
    expect(s.performance).toBe(100);
  });
});

describe('renderReportHtml', () => {
  it('escapes all site-controlled text', () => {
    const html = renderReportHtml({
      preparedBy: 'Acme & <b>Co</b>',
      companyName: '<script>alert(1)</script>',
      url: 'https://example.com/"onload="x',
      auditedAt: new Date('2026-12-12T10:00:00Z'),
      isMock: true,
      summary: '<img src=x onerror=alert(1)>',
      scores: { seo: 80 },
      vitals: { desktop: page().timing, mobile: undefined },
      mobileConditions: 'none',
      pagesVisited: ['https://example.com/<b>'],
      findings: [{ title: 'T <i>', category: 'SEO', severity: 'LOW', basis: 'INFERRED', evidence: '"quoted" & <tag>', businessImpact: 'x', recommendation: 'y', sourceUrl: null, offeringName: 'SEO', top: true }],
      screenshots: [],
    });
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('prepared by Acme &amp; &lt;b&gt;Co');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('Development mock');
    expect(html).toContain('Observation (AI)');
  });
});
