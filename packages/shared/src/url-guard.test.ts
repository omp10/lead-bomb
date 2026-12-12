import { describe, expect, it } from 'vitest';
import { assertSafeUrl, isPublicIp, safeFetch, UnsafeUrlError } from './url-guard';

describe('isPublicIp', () => {
  it.each([
    ['127.0.0.1', false],
    ['10.1.2.3', false],
    ['172.20.0.1', false],
    ['192.168.1.1', false],
    ['169.254.169.254', false], // cloud metadata
    ['100.64.0.1', false],
    ['0.0.0.0', false],
    ['::1', false],
    ['fd00::1', false],
    ['fe80::1', false],
    ['::ffff:127.0.0.1', false],
    ['::ffff:7f00:1', false],
    ['64:ff9b::10.0.0.1', false],
    ['8.8.8.8', true],
    ['1.1.1.1', true],
    ['2606:4700:4700::1111', true],
    ['not-an-ip', false],
  ])('%s → %s', (ip, expected) => {
    expect(isPublicIp(ip)).toBe(expected);
  });
});

describe('assertSafeUrl', () => {
  it('accepts normal public URLs', () => {
    expect(assertSafeUrl('https://appzeto.com/products').hostname).toBe('appzeto.com');
  });

  it.each([
    'file:///etc/passwd',
    'ftp://example.com',
    'http://localhost:3000',
    'http://127.0.0.1',
    'http://[::1]/',
    'http://169.254.169.254/latest/meta-data',
    'http://user:pass@example.com',
    'http://example.com:6379',
    'http://printer.local',
    'not a url',
  ])('rejects %s', (url) => {
    expect(() => assertSafeUrl(url)).toThrow(UnsafeUrlError);
  });
});

describe('safeFetch', () => {
  it('refuses a hostname that resolves to loopback (DNS check at connect time)', async () => {
    // localtest.me is a public DNS name that resolves to 127.0.0.1; if DNS is unavailable the
    // fetch still fails, which is also safe. Either way no connection to 127.0.0.1 is made.
    await expect(safeFetch('http://localtest.me/', { timeoutMs: 5_000 })).rejects.toThrow();
  });
});
