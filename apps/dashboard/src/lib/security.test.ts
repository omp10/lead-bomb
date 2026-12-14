import type { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { safeNext } from './safe-next';
import { proxiedPath } from './server/bff-rules';
import { ApiUnavailableError, isSameOriginMutation, refreshSession } from './server/session';

describe('safeNext (post-login redirect)', () => {
  it('keeps paths on this site', () => {
    expect(safeNext('/inbox/abc?x=1#m')).toBe('/inbox/abc?x=1#m');
    expect(safeNext('/')).toBe('/');
  });

  it.each([null, '', 'inbox', 'https://evil.com', '//evil.com', '/\\evil.com', '/\t/evil.com', '/\n/evil.com', '\\\\evil.com', 'javascript:alert(1)'])(
    'refuses %j',
    (v) => {
      expect(safeNext(v)).toBe('/');
    },
  );
});

describe('proxiedPath (what the dashboard proxy forwards)', () => {
  it('forwards normal API paths', () => {
    expect(proxiedPath(['leads', 'abc'])).toBe('leads/abc');
    expect(proxiedPath(['auth', 'me'])).toBe('auth/me');
    expect(proxiedPath(['users'])).toBe('users'); // "u/" prefix must not catch "users"
  });

  it.each([
    [['auth', 'login']],
    [['auth', 'refresh']],
    [['AUTH', 'Login']],
    [['webhooks', 'whatsapp']],
    [['u', 'token']],
    [['integrations', 'google', 'callback']],
    [['health', 'ready']],
    [['leads', '..', 'auth', 'login']],
    [['.', 'auth', 'login']],
    [['leads', '']],
    [[]],
  ])('refuses %j', (segments) => {
    expect(proxiedPath(segments)).toBeNull();
  });

  it('encodes segments so a slash cannot be smuggled in', () => {
    expect(proxiedPath(['leads', 'a/b'])).toBe('leads/a%2Fb');
  });
});

const req = (headers: Record<string, string>) => ({ headers: new Headers(headers) }) as unknown as NextRequest;

describe('isSameOriginMutation (CSRF)', () => {
  it('needs the custom header', () => {
    expect(isSameOriginMutation(req({ host: 'ai.example.com', origin: 'https://ai.example.com' }))).toBe(false);
  });
  it('accepts same-origin requests', () => {
    expect(isSameOriginMutation(req({ 'x-az-csrf': '1', host: 'ai.example.com', origin: 'https://ai.example.com' }))).toBe(true);
    expect(isSameOriginMutation(req({ 'x-az-csrf': '1', host: 'dashboard:3000', 'x-forwarded-host': 'ai.example.com', origin: 'https://ai.example.com' }))).toBe(true);
  });
  it('refuses other origins', () => {
    expect(isSameOriginMutation(req({ 'x-az-csrf': '1', host: 'ai.example.com', origin: 'https://evil.com' }))).toBe(false);
    expect(isSameOriginMutation(req({ 'x-az-csrf': '1', host: 'ai.example.com', origin: 'null' }))).toBe(false);
  });
});

describe('refreshSession (single flight)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const pair = { accessToken: 'a', accessTokenExpiresIn: 900, refreshToken: 'r2', refreshTokenExpiresAt: '2030-01-01T00:00:00Z' };

  it('shares one refresh between parallel requests (refresh tokens rotate)', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(pair), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const results = await Promise.all([refreshSession('rt-1', {}), refreshSession('rt-1', {}), refreshSession('rt-1', {})]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r?.accessToken === 'a')).toBe(true);
  });

  it('treats a rejected refresh token as signed out', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    await expect(refreshSession('rt-2', {})).resolves.toBeNull();
  });

  it('reports an outage and lets a later request retry', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error('ECONNREFUSED')).mockResolvedValueOnce(new Response(JSON.stringify(pair), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(refreshSession('rt-3', {})).rejects.toBeInstanceOf(ApiUnavailableError);
    await expect(refreshSession('rt-3', {})).resolves.toMatchObject({ accessToken: 'a' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
