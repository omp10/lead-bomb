import { describe, expect, it } from 'vitest';
import { isWithinSchedule } from '../processors/pipeline';
import { crawlSite, detectTechIndicators } from './crawler';
import { FixtureSiteFetcher, type PageSnapshot, type SiteFetcher } from './fetchers';

describe('crawlSite (fixture sites)', () => {
  it('visits the homepage first, then high-value pages, and finds contacts', async () => {
    const r = await crawlSite(new FixtureSiteFetcher(), 'https://spice-route-kitchen.invalid/', { maxPages: 4 });
    expect(r.pages[0]!.url).toBe('https://spice-route-kitchen.invalid/');
    const urls = r.pages.map((p) => p.url);
    expect(urls).toContain('https://spice-route-kitchen.invalid/contact');
    expect(urls).toContain('https://spice-route-kitchen.invalid/about');
    expect(r.pages.map((p) => p.text).join(' ')).toContain('hello@spice-route-kitchen.invalid');
    expect(r.robotsAvailable).toBe(true);
  });

  it('respects maxPages', async () => {
    const r = await crawlSite(new FixtureSiteFetcher(), 'https://spice-route-kitchen.invalid/', { maxPages: 2 });
    expect(r.pages).toHaveLength(2);
  });

  it('does not crawl paths that robots.txt disallows', async () => {
    const fetcher: SiteFetcher = {
      kind: 'fixture',
      robotsTxt: async () => 'User-agent: *\nDisallow: /private\n',
      open: async (url): Promise<PageSnapshot> => ({
        requestedUrl: url,
        finalUrl: url,
        status: 200,
        html: '<html><body><a href="/private/contact">Contact</a><a href="/about">About</a></body></html>',
        links: [
          { href: 'https://example.com/private/contact', text: 'Contact' },
          { href: 'https://example.com/about', text: 'About' },
        ],
      }),
    };
    const r = await crawlSite(fetcher, 'https://example.com/', { maxPages: 5 });
    expect(r.disallowed).toContain('https://example.com/private/contact');
    expect(r.pages.map((p) => p.url)).not.toContain('https://example.com/private/contact');
  });

  it('crawls nothing when robots.txt cannot be read', async () => {
    const fetcher: SiteFetcher = {
      kind: 'fixture',
      robotsTxt: async () => {
        throw new Error('HTTP 503');
      },
      open: async () => {
        throw new Error('should not be called');
      },
    };
    const r = await crawlSite(fetcher, 'https://example.com/', { maxPages: 5 });
    expect(r.pages).toHaveLength(0);
    expect(r.errors[0]!.error).toMatch(/robots\.txt unavailable/);
  });

  it('does not follow links to other sites', async () => {
    const r = await crawlSite(new FixtureSiteFetcher(), 'https://spice-route-kitchen.invalid/', { maxPages: 10 });
    expect(r.pages.every((p) => p.url.startsWith('https://spice-route-kitchen.invalid/'))).toBe(true);
  });
});

describe('detectTechIndicators', () => {
  it('finds aggregator links and platforms without AI', async () => {
    const r = await crawlSite(new FixtureSiteFetcher(), 'https://spice-route-kitchen.invalid/', { maxPages: 1 });
    const tech = detectTechIndicators(
      [{ ...r.pages[0]!, html: r.pages[0]!.html + '<script src="/wp-content/x.js"></script>' }],
      r.links,
    );
    expect(tech.aggregatorLinks.some((l) => l.includes('zomato'))).toBe(true);
    expect(tech.platforms).toContain('WordPress');
  });
});

describe('isWithinSchedule', () => {
  // 2026-12-14 is a Monday. 05:30 UTC = 11:00 in Asia/Kolkata.
  const mondayMorningIst = new Date('2026-12-14T05:30:00Z');
  it('is inside a 9–19 IST weekday window', () => {
    expect(isWithinSchedule({ timezone: 'Asia/Kolkata', startHour: 9, endHour: 19 }, mondayMorningIst)).toBe(true);
  });
  it('is outside the window late at night', () => {
    expect(isWithinSchedule({ timezone: 'Asia/Kolkata' }, new Date('2026-12-14T18:30:00Z'))).toBe(false); // 00:00 IST
  });
  it('respects allowed days', () => {
    expect(isWithinSchedule({ timezone: 'Asia/Kolkata', days: [2, 3] }, mondayMorningIst)).toBe(false);
  });
});
