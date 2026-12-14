import type { DiscoveryProvider, DiscoveryQuery, DiscoveryResult } from './types';
import { ProviderError } from './types';

/**
 * Instagram through Meta's official Graph API only (business discovery): public profile
 * data of Business and Creator accounts, looked up by username. No scraping, no logins.
 * Needs our own Instagram business account id and a long-lived access token.
 */

export interface InstagramProfile {
  username: string;
  name: string | null;
  biography: string | null;
  website: string | null;
  followers: number | null;
  posts: number | null;
}

const RESERVED = new Set(['p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'tv', 'direct', 'about', 'developer', 'legal', 'web', 'tags', 'locations']);

/** The username in an instagram.com profile link, or null for posts, reels, tags and other pages. */
export function instagramUsername(url?: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    if (!/(^|\.)instagram\.com$/i.test(u.hostname)) return null;
    const first = u.pathname.split('/').filter(Boolean)[0];
    if (!first || RESERVED.has(first.toLowerCase()) || !/^[A-Za-z0-9._]{1,30}$/.test(first)) return null;
    return first.toLowerCase();
  } catch {
    return null;
  }
}

export class InstagramClient {
  constructor(
    private readonly token: string,
    private readonly businessId: string,
    private readonly version: string,
  ) {}

  /** Public profile of a business/creator account; null when it is personal, private or missing. */
  async lookup(username: string): Promise<InstagramProfile | null> {
    if (!/^[a-z0-9._]{1,30}$/.test(username)) return null;
    const url = new URL(`https://graph.facebook.com/${this.version}/${encodeURIComponent(this.businessId)}`);
    url.searchParams.set('fields', `business_discovery.username(${username}){username,name,biography,website,followers_count,media_count}`);
    let res: Response;
    try {
      // Token in the Authorization header, never in a URL that could be logged.
      res = await fetch(url, { headers: { Authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(15_000) });
    } catch (err) {
      throw new ProviderError('instagram', 0, err instanceof Error ? err.message : 'network error');
    }
    const body = (await res.json().catch(() => ({}))) as {
      business_discovery?: { username?: string; name?: string; biography?: string; website?: string; followers_count?: number; media_count?: number };
      error?: { code?: number; message?: string };
    };
    if (!res.ok) {
      // 100/110 = not a business account or not found: just skip it. Rate limits and auth problems are real errors.
      if (res.status === 400 && [100, 110].includes(body.error?.code ?? 0)) return null;
      throw new ProviderError('instagram', res.status, (body.error?.message ?? `HTTP ${res.status}`).slice(0, 200));
    }
    const b = body.business_discovery;
    if (!b) return null;
    return {
      username: b.username ?? username,
      name: b.name ?? null,
      biography: b.biography ?? null,
      website: b.website ?? null,
      followers: b.followers_count ?? null,
      posts: b.media_count ?? null,
    };
  }
}

export function profileSnippet(p: InstagramProfile) {
  return [p.biography, p.followers != null ? `${p.followers.toLocaleString('en-IN')} Instagram followers, ${p.posts ?? 0} posts` : null].filter(Boolean).join(' · ');
}

/**
 * Finds business accounts by searching the web for instagram.com profiles (through a web
 * search provider such as Brave), then reads each profile through the official API.
 */
export class InstagramProvider implements DiscoveryProvider {
  readonly id = 'INSTAGRAM' as const;
  readonly isMock = false;
  readonly kinds: DiscoveryQuery['kind'][] = ['web'];

  constructor(
    private readonly web: DiscoveryProvider,
    private readonly client: InstagramClient,
    private readonly maxProfiles = 6,
  ) {}

  async search(q: DiscoveryQuery): Promise<DiscoveryResult[]> {
    const hits = await this.web.search({ ...q, query: `site:instagram.com ${q.query}`, kind: 'web' });
    const names = [...new Set(hits.map((h) => instagramUsername(h.url)).filter((n): n is string => Boolean(n)))].slice(0, this.maxProfiles);
    const out: DiscoveryResult[] = [];
    for (const n of names) {
      const p = await this.client.lookup(n);
      if (!p) continue;
      out.push({
        source: 'INSTAGRAM',
        isMock: false,
        title: `${p.name ?? p.username} (@${p.username}) on Instagram`,
        url: `https://www.instagram.com/${p.username}/`,
        snippet: profileSnippet(p),
        companyName: p.name ?? p.username,
        website: p.website,
        categories: ['instagram'],
      });
    }
    return out;
  }
}
