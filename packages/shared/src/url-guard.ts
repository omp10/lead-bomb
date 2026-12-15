import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';

/**
 * SSRF protection for every server-side fetch of a third-party URL (knowledge imports,
 * crawling, audits). Two layers:
 *  1. `assertSafeUrl` rejects bad schemes, credentials, odd ports and literal private IPs up front.
 *  2. `safeFetch` validates the *resolved* IP at connection time, so DNS rebinding
 *     (public IP on check, private IP on connect) cannot slip through. Redirects are
 *     followed manually and every hop is re-checked.
 */

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32], ['100::', 64],
] as const) blocked.addSubnet(net, prefix, 'ipv6');

/** Extract an embedded IPv4 from IPv4-mapped (::ffff:a.b.c.d) or NAT64 (64:ff9b::/96) addresses. */
function embeddedIpv4(ip: string): string | undefined {
  const lower = ip.toLowerCase();
  const dotted = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (dotted) return dotted[1];
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const a = parseInt(hex[1]!, 16);
    const b = parseInt(hex[2]!, 16);
    return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  return undefined;
}

export function isPublicIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !blocked.check(ip, 'ipv4');
  if (family === 6) {
    const v4 = embeddedIpv4(ip);
    if (v4) return !blocked.check(v4, 'ipv4');
    return !blocked.check(ip, 'ipv6');
  }
  return false;
}

export interface UrlGuardOptions {
  allowedPorts?: number[];
}

const DEFAULT_PORTS = [80, 443];

export function assertSafeUrl(raw: string | URL, opts: UrlGuardOptions = {}): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('Not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UnsafeUrlError(`Scheme ${url.protocol} not allowed`);
  if (url.username || url.password) throw new UnsafeUrlError('Credentials in URLs are not allowed');
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!(opts.allowedPorts ?? DEFAULT_PORTS).includes(port)) throw new UnsafeUrlError(`Port ${port} not allowed`);

  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new UnsafeUrlError(`Host ${host} not allowed`);
  }
  if (isIP(host) && !isPublicIp(host)) throw new UnsafeUrlError(`Address ${host} is not public`);
  return url;
}

type LookupFn = typeof dnsLookup;

/** DNS lookup that refuses to hand non-public addresses to the socket. */
export const guardedLookup = ((hostname: string, options: unknown, callback: unknown) => {
  const cb = (typeof options === 'function' ? options : callback) as (
    err: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number,
  ) => void;
  const opts = (typeof options === 'object' && options ? options : {}) as { all?: boolean; family?: number };
  dnsLookup(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) return cb(err, []);
    const list = addresses as LookupAddress[];
    const bad = list.find((a) => !isPublicIp(a.address));
    if (bad || list.length === 0) {
      const e = new UnsafeUrlError(`${hostname} resolves to a non-public address`) as unknown as NodeJS.ErrnoException;
      e.code = 'EUNSAFEADDR';
      return cb(e, []);
    }
    if (opts.all) return cb(null, list);
    cb(null, list[0]!.address, list[0]!.family);
  });
}) as unknown as LookupFn;

const guardedAgent = new Agent({ connect: { lookup: guardedLookup }, connections: 16 });

/**
 * Posts JSON to an address an admin entered. Same network guard as safeFetch (public addresses
 * only, checked again at connection time); redirects are not followed and the reply is not read.
 */
export async function safePostJson(rawUrl: string, body: string, headers: Record<string, string> = {}, timeoutMs = 10_000): Promise<number> {
  const res = await undiciFetch(assertSafeUrl(rawUrl), {
    method: 'POST',
    dispatcher: guardedAgent,
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
  await res.body?.cancel();
  return res.status;
}

export interface SafeFetchOptions extends UrlGuardOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  /** Content types accepted, by prefix (e.g. "text/html"). Empty = any. */
  acceptTypes?: string[];
}

export interface SafeFetchResult {
  url: string;
  status: number;
  contentType: string;
  body: string;
  redirects: string[];
}

/**
 * How our crawler identifies itself, and the name website owners use for it in robots.txt.
 * Set BOT_NAME and BOT_INFO_URL so it names the company that runs it.
 */
export const BOT_NAME = (process.env.BOT_NAME ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 40) || 'AppzetoBot';
export const BOT_INFO_URL = /^https?:\/\/[\w.:/-]+$/.test(process.env.BOT_INFO_URL ?? '') ? process.env.BOT_INFO_URL! : BOT_NAME === 'AppzetoBot' ? 'https://appzeto.com' : 'business research; respects robots.txt';
export const DEFAULT_USER_AGENT = `${BOT_NAME}/0.1 (+business research; respects robots.txt)`;

export async function safeFetch(rawUrl: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const { timeoutMs = 15_000, maxBytes = 2 * 1024 * 1024, maxRedirects = 3, acceptTypes = [] } = opts;
  let url = assertSafeUrl(rawUrl, opts);
  const redirects: string[] = [];
  const signal = AbortSignal.timeout(timeoutMs);

  for (let hop = 0; ; hop++) {
    const res = await undiciFetch(url, {
      dispatcher: guardedAgent,
      redirect: 'manual',
      signal,
      headers: { 'user-agent': DEFAULT_USER_AGENT, accept: 'text/html,text/plain,*/*;q=0.5', ...opts.headers },
    });

    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      await res.body?.cancel();
      if (hop >= maxRedirects) throw new UnsafeUrlError('Too many redirects');
      url = assertSafeUrl(new URL(res.headers.get('location')!, url), opts);
      redirects.push(url.toString());
      continue;
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (acceptTypes.length && !acceptTypes.some((t) => contentType.toLowerCase().startsWith(t))) {
      await res.body?.cancel();
      throw new UnsafeUrlError(`Content type ${contentType || 'unknown'} not accepted`);
    }
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > maxBytes) {
      await res.body?.cancel();
      throw new UnsafeUrlError(`Response too large (${declared} bytes)`);
    }

    const chunks: Uint8Array[] = [];
    let size = 0;
    if (res.body) {
      for await (const chunk of res.body) {
        size += chunk.byteLength;
        if (size > maxBytes) throw new UnsafeUrlError(`Response exceeded ${maxBytes} bytes`);
        chunks.push(chunk);
      }
    }
    return {
      url: url.toString(),
      status: res.status,
      contentType,
      body: Buffer.concat(chunks).toString('utf8'),
      redirects,
    };
  }
}
