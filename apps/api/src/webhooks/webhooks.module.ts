import { createHmac, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
  type RawBodyRequest,
  Req,
  Res,
} from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { applyWhatsAppStatus, suppressContact, type Prisma } from '@appzeto/database';
import { CALENDAR_SCOPES, exchangeGoogleCode, googleAuthUrl, parseWatiWebhook, parseWhatsAppWebhook, verifyMetaSignature, type WhatsAppEvent } from '@appzeto/integrations';
import { type ApiEnv, encryptSecret, JOB_PRIORITY, type NormalizedInbound, parseSetting, PERMISSIONS, PROVIDER_CHATS, PROVIDER_NAME, QUEUES, SETTINGS, safeEqual, type WhatsAppProvider, verifyUnsubscribeToken } from '@appzeto/shared';
import { type AuthUser, CurrentUser, Public, RequirePermissions } from '../common/auth.decorators';
import { AuditLogService } from '../common/audit-log.service';
import { esc, page } from '../common/public-page';
import { ENV } from '../config/env.module';
import { QueueService } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';

const maskEmail = (e: string) => e.replace(/^(.)(.*)(@.*)$/, (_, a: string, b: string, c: string) => `${a}${'•'.repeat(Math.min(b.length, 6))}${c}`);

@Injectable()
export class WebhooksService {
  private readonly log = new Logger('Webhooks');

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly redis: RedisService,
    private readonly audit: AuditLogService,
    @Inject(ENV) private readonly env: ApiEnv,
  ) {}

  /* ───────────── WhatsApp ───────────── */

  verifyWhatsApp(mode?: string, token?: string, challenge?: string) {
    if (!this.env.WHATSAPP_VERIFY_TOKEN) throw new NotFoundException();
    if (mode !== 'subscribe' || !token || !safeEqual(token, this.env.WHATSAPP_VERIFY_TOKEN) || !challenge) throw new ForbiddenException();
    return challenge;
  }

  async receiveWhatsApp(raw: Buffer | undefined, signature: string | undefined, body: unknown) {
    if (!this.env.WHATSAPP_APP_SECRET) throw new NotFoundException();
    if (!raw || !verifyMetaSignature(raw, signature, this.env.WHATSAPP_APP_SECRET)) {
      // Unsigned or forged: nothing is stored or processed.
      this.log.warn('Rejected WhatsApp webhook with an invalid signature');
      throw new ForbiddenException('Invalid signature');
    }
    return this.storeWhatsApp(parseWhatsAppWebhook(body), true);
  }

  /** WATI does not sign its calls: the long secret in the address is the proof. */
  async receiveWati(secret: string, body: unknown) {
    const expected = this.env.WATI_WEBHOOK_SECRET;
    if (!expected || !safeEqual(secret, expected)) throw new NotFoundException();
    return this.storeWhatsApp(parseWatiWebhook(body), false);
  }

  /** Same path for every provider: messages are stored once and queued, delivery updates applied. */
  private async storeWhatsApp(events: WhatsAppEvent[], signatureValid: boolean) {
    let messages = 0;
    let statuses = 0;
    for (const item of events) {
      if (item.kind === 'message') {
        const payload: NormalizedInbound = {
          channel: 'WHATSAPP',
          externalId: item.id,
          threadId: item.fromE164,
          from: item.fromE164,
          fromName: item.profileName,
          subject: null,
          text: item.text.slice(0, 10_000),
          rfcMessageId: null,
          references: [],
          headers: {},
          receivedAt: item.timestamp.toISOString(),
          isMock: false,
        };
        const ev = await this.prisma.db.webhookEvent
          .create({ data: { provider: 'WHATSAPP', externalId: item.id, eventType: `message.${item.type}`, signatureValid, payload: payload as unknown as Prisma.InputJsonValue } })
          .catch(async (err: { code?: string }) => {
            if (err.code !== 'P2002') throw err;
            // A replay is ignored, unless the first try was stored but never reached the queue.
            return this.prisma.db.webhookEvent.findFirst({ where: { provider: 'WHATSAPP', externalId: item.id, status: 'RECEIVED' } });
          });
        if (ev) {
          await this.queues.get(QUEUES.CONVERSATION_INBOUND).add('inbound', { webhookEventId: ev.id }, { jobId: `inbound-${ev.id}`, priority: JOB_PRIORITY.CONVERSATION });
          messages++;
        }
      } else if (item.kind === 'preference') {
        // Their own "stop marketing" switch in WhatsApp. Switching it back on is not a new opt-in with us.
        if (item.stop) await suppressContact(this.prisma.db, { phoneE164: item.fromE164 }, 'OPT_OUT_REPLY', 'switched off our marketing messages in WhatsApp');
      } else if (await applyWhatsAppStatus(this.prisma.db, { ids: item.ids ?? [item.id], status: item.status, at: item.timestamp, error: item.error, errorCode: item.errorCode })) {
        statuses++;
      }
    }
    return { messages, statuses };
  }

  /* ───────────── Unsubscribe ───────────── */

  /** The sender's name on public pages, escaped. */
  private async companyName() {
    const row = await this.prisma.db.systemSetting.findUnique({ where: { key: 'company.profile' } });
    return esc((row ? parseSetting('company.profile', row.value) : SETTINGS['company.profile'].default).name);
  }

  async unsubscribePage(token: string) {
    const p = verifyUnsubscribeToken(token, this.env.ENCRYPTION_KEY);
    if (!p) return { status: 400, html: page('Link not valid', '<p>This unsubscribe link is not valid. Reply to the email with "unsubscribe" and we will remove you.</p>') };
    const target = p.target.replace(/^email:/, '');
    return {
      status: 200,
      // GET never unsubscribes by itself: mail scanners open links. The button (or a one-click POST from the mail client) does.
      html: page(
        'Unsubscribe',
        `<p>Stop all emails from ${await this.companyName()} to <strong>${esc(maskEmail(target))}</strong>?</p><form method="post"><button type="submit">Unsubscribe</button></form>`,
      ),
    };
  }

  async unsubscribe(token: string, ip: string | undefined) {
    const p = verifyUnsubscribeToken(token, this.env.ENCRYPTION_KEY);
    if (!p || !p.target.startsWith('email:')) return { status: 400, html: page('Link not valid', '<p>This unsubscribe link is not valid.</p>') };
    const email = p.target.slice(6);
    await suppressContact(this.prisma.db, { email }, 'UNSUBSCRIBE', 'unsubscribe link');
    await this.audit.record({ actorType: 'SYSTEM', action: 'compliance.unsubscribe', entityType: 'Contact', entityId: p.contactId, ip });
    return { status: 200, html: page("You're unsubscribed", `<p>${esc(maskEmail(email))} will not receive any more emails from ${await this.companyName()}.</p>`) };
  }

  /* ───────────── Google (Gmail) connection ───────────── */

  private googleConfig() {
    if (!this.env.GOOGLE_CLIENT_ID || !this.env.GOOGLE_CLIENT_SECRET) throw new BadRequestException('Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET first (see docs/integrations.md)');
    return { clientId: this.env.GOOGLE_CLIENT_ID, clientSecret: this.env.GOOGLE_CLIENT_SECRET, redirectUri: `${this.env.API_PUBLIC_URL.replace(/\/$/, '')}/api/v1/integrations/google/callback` };
  }

  async googleConnect(user: AuthUser) {
    const cfg = this.googleConfig();
    const nonce = randomBytes(24).toString('base64url');
    // One-time state bound to the user, valid 10 minutes (CSRF protection for the OAuth callback).
    await this.redis.client.set(`oauth:google:${nonce}`, user.id, 'EX', 600);
    const state = `${nonce}.${createHmac('sha256', this.env.JWT_ACCESS_SECRET).update(nonce).digest('base64url').slice(0, 22)}`;
    return { url: googleAuthUrl(cfg, state) };
  }

  async googleCallback(q: { code?: string; state?: string; error?: string }) {
    const dash = `${this.env.DASHBOARD_URL.split(',')[0]!.trim().replace(/\/$/, '')}/settings/integrations`;
    if (q.error) return `${dash}?google=error&reason=${encodeURIComponent(q.error.slice(0, 50))}`;
    const [nonce, sig] = (q.state ?? '').split('.');
    if (!nonce || !sig || !safeEqual(sig, createHmac('sha256', this.env.JWT_ACCESS_SECRET).update(nonce).digest('base64url').slice(0, 22))) throw new ForbiddenException('Invalid state');
    const userId = await this.redis.client.getdel(`oauth:google:${nonce}`);
    if (!userId || !q.code) throw new ForbiddenException('Expired or reused state');
    try {
      const t = await exchangeGoogleCode(this.googleConfig(), q.code);
      const encryptedData = encryptSecret(JSON.stringify({ refreshToken: t.refreshToken }), this.env.ENCRYPTION_KEY);
      await this.prisma.db.integrationCredential.upsert({
        where: { provider_label: { provider: 'GOOGLE_WORKSPACE', label: 'default' } },
        create: { provider: 'GOOGLE_WORKSPACE', label: 'default', status: 'CONNECTED', encryptedData, scopes: t.scopes, publicInfo: { email: t.email } },
        update: { status: 'CONNECTED', encryptedData, scopes: t.scopes, publicInfo: { email: t.email } },
      });
      await this.audit.record({ actorUserId: userId, action: 'integration.google_connected', entityType: 'IntegrationCredential', metadata: { email: t.email, scopes: t.scopes } });
      return `${dash}?google=connected`;
    } catch (err) {
      this.log.warn(`Google connection failed: ${(err as Error).message}`);
      return `${dash}?google=error`;
    }
  }

  async integrations() {
    const creds = await this.prisma.db.integrationCredential.findMany({ select: { id: true, provider: true, label: true, status: true, publicInfo: true, scopes: true, updatedAt: true } });
    const e = this.env;
    const stored = await this.prisma.db.systemSetting.findUnique({ where: { key: 'channels.whatsapp' } });
    let provider: WhatsAppProvider = SETTINGS['channels.whatsapp'].default.provider;
    try {
      if (stored) provider = parseSetting('channels.whatsapp', stored.value).provider;
    } catch {
      // keep the default
    }
    const metaReady = Boolean(e.WHATSAPP_PHONE_NUMBER_ID && e.WHATSAPP_ACCESS_TOKEN && e.WHATSAPP_GRAPH_API_VERSION);
    const configured: Record<WhatsAppProvider, boolean> = { meta: metaReady, wati: Boolean(e.WATI_API_URL && e.WATI_API_TOKEN), aisensy: Boolean(e.AISENSY_API_KEY) };
    const webhook: Record<WhatsAppProvider, boolean> = { meta: Boolean(e.WHATSAPP_APP_SECRET && e.WHATSAPP_VERIFY_TOKEN), wati: Boolean(e.WATI_WEBHOOK_SECRET), aisensy: false };
    const ready = configured[provider];
    const state = (p: WhatsAppProvider) => ({ configured: configured[p], webhook: webhook[p], conversations: PROVIDER_CHATS[p] });
    const base = e.API_PUBLIC_URL.replace(/\/+$/, '');
    return {
      credentials: creds,
      whatsappProviders: {
        selected: provider,
        meta: state('meta'),
        wati: state('wati'),
        aisensy: state('aisensy'),
        // This list is for integration admins only; WATI's address holds its secret.
        webhookUrl: provider === 'meta' ? `${base}/api/v1/webhooks/whatsapp` : provider === 'wati' && e.WATI_WEBHOOK_SECRET ? `${base}/api/v1/webhooks/wati/${e.WATI_WEBHOOK_SECRET}` : null,
      },
      channels: {
        mockMode: e.CHANNELS_MOCK,
        mailbox: e.MAILBOX_ADDRESS ?? null,
        email: e.MAILBOX_ADDRESS && !e.CHANNELS_MOCK ? 'mailbox' : creds.some((c) => c.provider === 'GOOGLE_WORKSPACE' && c.status === 'CONNECTED') && !e.CHANNELS_MOCK ? 'gmail' : e.NODE_ENV === 'production' && !e.CHANNELS_MOCK ? 'not connected' : 'mock',
        whatsapp: ready && !e.CHANNELS_MOCK ? `${PROVIDER_NAME[provider]}${PROVIDER_CHATS[provider] ? '' : ' (templates only)'}`.toLowerCase() : e.NODE_ENV === 'production' && !e.CHANNELS_MOCK ? 'not configured' : 'mock',
        whatsappWebhook: webhook[provider],
        googleOAuthConfigured: Boolean(e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET),
        calendar: (() => {
          const g = creds.find((c) => c.provider === 'GOOGLE_WORKSPACE' && c.status === 'CONNECTED');
          if (g && !e.CHANNELS_MOCK) return CALENDAR_SCOPES.every((s) => g.scopes.includes(s)) ? 'google' : 'reconnect Google to grant calendar access';
          return e.NODE_ENV === 'production' && !e.CHANNELS_MOCK ? 'not connected' : 'mock';
        })(),
      },
    };
  }

  async googleDisconnect(user: AuthUser) {
    const r = await this.prisma.db.integrationCredential.updateMany({
      where: { provider: 'GOOGLE_WORKSPACE', label: 'default' },
      data: { status: 'DISCONNECTED', encryptedData: encryptSecret('{}', this.env.ENCRYPTION_KEY) },
    });
    await this.audit.record({ actorUserId: user.id, action: 'integration.google_disconnected', entityType: 'IntegrationCredential' });
    return { disconnected: r.count > 0 };
  }
}

@Controller()
export class WebhooksController {
  constructor(private readonly service: WebhooksService) {}

  @Public()
  @SkipThrottle()
  @Get('webhooks/whatsapp')
  verify(@Query('hub.mode') mode?: string, @Query('hub.verify_token') token?: string, @Query('hub.challenge') challenge?: string) {
    return this.service.verifyWhatsApp(mode, token, challenge);
  }

  @Public()
  @SkipThrottle()
  @Post('webhooks/whatsapp')
  @HttpCode(200)
  receive(@Req() req: RawBodyRequest<Request>) {
    return this.service.receiveWhatsApp(req.rawBody, req.header('x-hub-signature-256'), req.body);
  }

  @Public()
  @SkipThrottle()
  @Post('webhooks/wati/:secret')
  @HttpCode(200)
  wati(@Param('secret') secret: string, @Body() body: unknown) {
    return this.service.receiveWati(secret, body);
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('u/:token')
  async unsubscribePage(@Param('token') token: string, @Res() res: Response) {
    const r = await this.service.unsubscribePage(token);
    res.status(r.status).type('html').setHeader('Cache-Control', 'no-store').setHeader('Referrer-Policy', 'no-referrer').send(r.html);
  }

  /** Handles both the button and RFC 8058 one-click POSTs from mail clients. */
  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('u/:token')
  async unsubscribe(@Param('token') token: string, @Req() req: Request, @Res() res: Response) {
    const r = await this.service.unsubscribe(token, req.ip);
    res.status(r.status).type('html').setHeader('Cache-Control', 'no-store').send(r.html);
  }

  @Get('integrations')
  @RequirePermissions(PERMISSIONS.INTEGRATIONS_MANAGE)
  integrations() {
    return this.service.integrations();
  }

  @Post('integrations/google/connect')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.INTEGRATIONS_MANAGE)
  connect(@CurrentUser() user: AuthUser) {
    return this.service.googleConnect(user);
  }

  @Public()
  @Get('integrations/google/callback')
  async callback(@Query() q: { code?: string; state?: string; error?: string }, @Res() res: Response) {
    res.redirect(302, await this.service.googleCallback(q));
  }

  @Delete('integrations/google')
  @RequirePermissions(PERMISSIONS.INTEGRATIONS_MANAGE)
  disconnect(@CurrentUser() user: AuthUser) {
    return this.service.googleDisconnect(user);
  }
}

@Module({ controllers: [WebhooksController], providers: [WebhooksService] })
export class WebhooksModule {}
