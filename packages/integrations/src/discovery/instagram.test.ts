import { afterEach, describe, expect, it, vi } from 'vitest';
import { InstagramClient, instagramUsername } from './instagram';

describe('instagramUsername', () => {
  it('reads profile links and ignores posts and tags', () => {
    expect(instagramUsername('https://www.instagram.com/Indore_Bites/')).toBe('indore_bites');
    expect(instagramUsername('instagram.com/cafe.xyz?hl=en')).toBe('cafe.xyz');
    expect(instagramUsername('https://www.instagram.com/p/C123abc/')).toBeNull();
    expect(instagramUsername('https://www.instagram.com/explore/tags/food/')).toBeNull();
    expect(instagramUsername('https://example.com/abc')).toBeNull();
  });
});

describe('InstagramClient', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('reads a business profile and sends the token in a header, not the URL', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ business_discovery: { username: 'indore_bites', name: 'Indore Bites', biography: 'Cloud kitchen', website: 'https://indorebites.in', followers_count: 5400, media_count: 210 } }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const p = await new InstagramClient('secret-token', '178414', 'v25.0').lookup('indore_bites');
    expect(p).toMatchObject({ name: 'Indore Bites', website: 'https://indorebites.in', followers: 5400 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).not.toContain('secret-token');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret-token');
  });
  it('skips personal or missing accounts', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 110, message: 'Invalid user id' } }), { status: 400 })));
    expect(await new InstagramClient('t', '1', 'v25.0').lookup('someone')).toBeNull();
  });
});
