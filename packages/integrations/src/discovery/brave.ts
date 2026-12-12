import { type DiscoveryProvider, type DiscoveryQuery, type DiscoveryResult, fetchJson } from './types';

interface BraveWebResponse {
  web?: { results?: { title: string; url: string; description?: string; age?: string; page_age?: string }[] };
}
interface BraveNewsResponse {
  results?: { title: string; url: string; description?: string; age?: string; page_age?: string }[];
}

const stripTags = (s = '') => s.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'");

/** Brave Search API (web + news). https://api-dashboard.search.brave.com/app/documentation */
export class BraveSearchProvider implements DiscoveryProvider {
  readonly id = 'BRAVE_SEARCH' as const;
  readonly isMock = false;
  readonly kinds: DiscoveryQuery['kind'][] = ['web', 'news'];

  constructor(private readonly apiKey: string) {}

  async search(q: DiscoveryQuery): Promise<DiscoveryResult[]> {
    const params = new URLSearchParams({
      q: q.query.slice(0, 400),
      count: String(Math.min(q.count, 20)),
      safesearch: 'strict',
    });
    if (q.countryCode) params.set('country', q.countryCode);
    const endpoint = q.kind === 'news' ? 'news/search' : 'web/search';
    const data = await fetchJson<BraveWebResponse & BraveNewsResponse>('brave', `https://api.search.brave.com/res/v1/${endpoint}?${params}`, {
      headers: { Accept: 'application/json', 'X-Subscription-Token': this.apiKey },
    });
    const items = q.kind === 'news' ? (data.results ?? []) : (data.web?.results ?? []);
    return items.map((r) => ({
      source: this.id,
      isMock: false,
      title: stripTags(r.title),
      url: r.url,
      snippet: stripTags(r.description),
      publishedAt: r.page_age ?? r.age ?? null,
    }));
  }
}
