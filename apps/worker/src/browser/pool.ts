import { lookup } from 'node:dns/promises';
import { type Browser, type BrowserContext, chromium } from 'playwright';
import { BOT_INFO_URL, BOT_NAME, assertSafeUrl, isPublicIp } from '@appzeto/shared';
import type { Logger } from 'pino';

/** Honest user agent: identifies the bot. No fingerprint spoofing or evasion (by design). */
export const BOT_USER_AGENT =
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 ${BOT_NAME}/0.1 (+${BOT_INFO_URL})`;

export interface DeviceProfile {
  viewport: { width: number; height: number };
  isMobile: boolean;
  hasTouch: boolean;
  deviceScaleFactor: number;
}
export const DESKTOP: DeviceProfile = { viewport: { width: 1366, height: 768 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 };
export const MOBILE: DeviceProfile = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

export type FixtureResolver = (url: string) => { status: number; contentType: string; body: string } | null;

const BLOCKED_RESOURCE_TYPES = new Set(['media', 'font', 'websocket', 'eventsource', 'manifest']);
const IDLE_CLOSE_MS = 3 * 60_000;
const hostVerdicts = new Map<string, { ok: boolean; at: number }>();

/** True when every address the host resolves to is public. Cached briefly. */
async function hostIsPublic(host: string): Promise<boolean> {
  const cached = hostVerdicts.get(host);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.ok;
  let ok = false;
  try {
    const addrs = await lookup(host, { all: true });
    ok = addrs.length > 0 && addrs.every((a) => isPublicIp(a.address));
  } catch {
    ok = false;
  }
  hostVerdicts.set(host, { ok, at: Date.now() });
  return ok;
}

/**
 * Shares one browser process between jobs and gives each job its own isolated context
 * (no shared cookies, storage or cache). A semaphore caps concurrent contexts so a 4 vCPU
 * VPS is not overwhelmed; the browser is closed after a few idle minutes to free RAM.
 */
export class BrowserPool {
  private browser?: Browser;
  private launching?: Promise<Browser>;
  private active = 0;
  private waiters: (() => void)[] = [];
  private idleTimer?: NodeJS.Timeout;
  private closed = false;

  constructor(
    private readonly opts: { maxConcurrency: number; channel?: 'chrome' | 'msedge'; log: Logger },
  ) {}

  private async getBrowser(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    this.launching ??= chromium
      .launch({
        headless: true,
        channel: this.opts.channel,
        args: ['--disable-dev-shm-usage', '--no-first-run', '--disable-extensions', '--disable-background-networking'],
      })
      .then((b) => {
        this.browser = b;
        b.on('disconnected', () => (this.browser = undefined));
        this.opts.log.info({ version: b.version(), channel: this.opts.channel ?? 'bundled-chromium' }, 'browser launched');
        return b;
      })
      .finally(() => (this.launching = undefined));
    return this.launching;
  }

  private async acquire() {
    if (this.closed) throw new Error('Browser pool is closed');
    if (this.active >= this.opts.maxConcurrency) await new Promise<void>((r) => this.waiters.push(r));
    this.active++;
    clearTimeout(this.idleTimer);
  }

  private release() {
    this.active--;
    this.waiters.shift()?.();
    if (this.active === 0 && !this.waiters.length) {
      this.idleTimer = setTimeout(() => void this.browser?.close().catch(() => undefined), IDLE_CLOSE_MS);
      this.idleTimer.unref();
    }
  }

  /**
   * Runs `fn` with a fresh, guarded context that is always closed afterwards.
   * `fixtures` (development mock only) answers requests for reserved `.invalid` hosts from
   * built-in HTML instead of the network; every other request still goes through the guard.
   */
  async withContext<T>(
    fn: (ctx: BrowserContext) => Promise<T>,
    opts: { device?: DeviceProfile; fixtures?: FixtureResolver } = {},
  ): Promise<T> {
    const device = opts.device ?? DESKTOP;
    await this.acquire();
    let context: BrowserContext | undefined;
    try {
      const browser = await this.getBrowser();
      context = await browser.newContext({
        ...device,
        userAgent: BOT_USER_AGENT,
        acceptDownloads: false,
        serviceWorkers: 'block',
        javaScriptEnabled: true,
        locale: 'en-IN',
      });
      context.setDefaultTimeout(15_000);
      await context.route('**/*', async (route) => {
        const req = route.request();
        if (BLOCKED_RESOURCE_TYPES.has(req.resourceType())) return route.abort('blockedbyclient');
        const url = req.url();
        if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
        if (opts.fixtures && /^https?:\/\/[^/]+\.invalid(?::\d+)?(\/|$)/i.test(url)) {
          const hit = opts.fixtures(url);
          return hit ? route.fulfill(hit) : route.fulfill({ status: 404, contentType: 'text/html', body: '<h1>Not found</h1>' });
        }
        try {
          const parsed = assertSafeUrl(url, { allowedPorts: [80, 443] });
          if (!(await hostIsPublic(parsed.hostname.replace(/^\[|\]$/g, '')))) return route.abort('blockedbyclient');
        } catch {
          return route.abort('blockedbyclient');
        }
        return route.continue();
      });
      return await fn(context);
    } finally {
      await context?.close().catch(() => undefined);
      this.release();
    }
  }

  get stats() {
    return { active: this.active, waiting: this.waiters.length, browserOpen: Boolean(this.browser?.isConnected()) };
  }

  async close() {
    this.closed = true;
    clearTimeout(this.idleTimer);
    await this.browser?.close().catch(() => undefined);
  }
}
