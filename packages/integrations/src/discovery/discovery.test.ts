import { afterEach, describe, expect, it, vi } from 'vitest';
import { BraveSearchProvider } from './brave';
import { GooglePlacesProvider } from './google-places';
import { isMockUrl, MOCK_SITES, MockDiscoveryProvider } from './mock';
import { ProviderError } from './types';

afterEach(() => vi.unstubAllGlobals());

describe('MockDiscoveryProvider', () => {
  it('returns labelled fictional results on reserved .invalid domains', async () => {
    const p = new MockDiscoveryProvider('BRAVE_SEARCH', ['web']);
    const results = await p.search({ query: 'restaurant indore launching app', kind: 'web', count: 10 });
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => r.isMock)).toBe(true);
    for (const r of results.filter((x) => x.website)) {
      expect(isMockUrl(r.website)).toBe(true);
      expect(MOCK_SITES[new URL(r.website!).hostname]).toBeDefined();
    }
  });

  it('places queries only return businesses with a website', async () => {
    const p = new MockDiscoveryProvider('GOOGLE_PLACES', ['places']);
    const results = await p.search({ query: 'restaurant in Indore', kind: 'places', count: 10 });
    expect(results.every((r) => r.website)).toBe(true);
  });
});

describe('BraveSearchProvider', () => {
  it('maps web results and sends the key in a header, not the URL', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ web: { results: [{ title: 'Acme', url: 'https://acme.example/', description: 'We build <strong>things</strong>' }] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const results = await new BraveSearchProvider('secret-key').search({ query: 'acme', kind: 'web', count: 5, countryCode: 'IN' });
    expect(results[0]).toMatchObject({ title: 'Acme', url: 'https://acme.example/', isMock: false, source: 'BRAVE_SEARCH' });
    expect(results[0]!.snippet).not.toContain('<strong>');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).not.toContain('secret-key');
    expect((init.headers as Record<string, string>)['X-Subscription-Token']).toBe('secret-key');
  });

  it('marks 429 as retryable and 401 as permanent', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('rate limited', { status: 429 })));
    await expect(new BraveSearchProvider('k').search({ query: 'x', kind: 'web', count: 1 })).rejects.toMatchObject({ retryable: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad key', { status: 401 })));
    const err = await new BraveSearchProvider('k').search({ query: 'x', kind: 'web', count: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.retryable).toBe(false);
  });
});

describe('GooglePlacesProvider', () => {
  it('skips permanently closed places', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            places: [
              { id: 'a', displayName: { text: 'Open Cafe' }, websiteUri: 'https://open.example/', businessStatus: 'OPERATIONAL' },
              { id: 'b', displayName: { text: 'Closed Cafe' }, businessStatus: 'CLOSED_PERMANENTLY' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    const results = await new GooglePlacesProvider('k').search({ query: 'cafe in Indore', kind: 'places', count: 5 });
    expect(results.map((r) => r.companyName)).toEqual(['Open Cafe']);
  });

  it('reads city and country when some address components have no types (real API response)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            places: [
              {
                id: 'a',
                displayName: { text: 'RG Cloud Kitchen' },
                addressComponents: [
                  { longText: '12' }, // Google sends some components without `types`
                  { longText: 'Indore', types: ['locality', 'political'] },
                  { longText: 'India', types: ['country', 'political'] },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    const [r] = await new GooglePlacesProvider('k').search({ query: 'cloud kitchen in Indore', kind: 'places', count: 5 });
    expect(r).toMatchObject({ companyName: 'RG Cloud Kitchen', city: 'Indore', country: 'India' });
  });
});
