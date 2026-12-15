import { createHmac, randomBytes } from 'node:crypto';
import {
  BadRequestException,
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
import { suppressContact, type Prisma } from '@appzeto/database';
import { CALENDAR_SCOPES, exchangeGoogleCode, googleAuthUrl, parseWhatsAppWebhook, verifyMetaSignature } from '@appzeto/integrations';
import { type ApiEnv, encryptSecret, JOB_PRIORITY, type NormalizedInbound, parseSetting, PERMISSIONS, QUEUES, SETTINGS, safeEqual, verifyUnsubscribeToken } from '@appzeto/shared';
import { type AuthUser, CurrentUser, Public, RequirePermissions } from '../common/auth.decorators';
import { AuditLogService } from '../common/audit-log.service';
import { ENV } from '../config/env.module';
import { QueueService } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,Arial,sans-serif;max-width:480px;margin:12vh auto;padding:0 20px;color:#222;line-height:1.5}button{font:inherit;padding:10px 18px;border-radius:6px;border:1px solid #333;background:#222;color:#fff;cursor:pointer}</style>
</head><body><h1 style="font-size:22px">${esc(title)}</h1>${body}</body></html>`;
const maskEmail = (e: string) => e.replace(/^(.)(.*)(@.*)$/, (_, a: string, b: string, c: string) => `${a}${'•'.repeat(Math.min(b.length, 6))}${c}`);
const STATUS_RANK: Record<string, number> = { SENT: 1, DELIVERED: 2, READ: 3 };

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
    let messages = 0;
    let statuses = 0;
    for (const item of parseWhatsAppWebhook(body)) {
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
          .create({ data: { provider: 'WHATSAPP', externalId: item.id, eventType: `message.${item.type}`, signatureValid: true, payload: payload as unknown as Prisma.InputJsonValue } })
          .catch((err: { code?: string }) => (err.code === 'P2002' ? null : Promise.reject(err))); // replay → ignored
        if (ev) {
          await this.queues.get(QUEUES.CONVERSATION_INBOUND).add('inbound', { webhookEventId: ev.id }, { jobId: `inbound-${ev.id}`, priority: JOB_PRIORITY.CONVERSATION });
          messages++;
        }
      } else {
        const next = item.status.toUpperCase();
        const msg = await this.prisma.db.message.findFirst({ where: { externalId: item.id, direction: 'OUTBOUND' }, select: { id: true, status: true } });
        if (!msg) continue;
        if (next === 'FAILED') {
          await this.prisma.db.message.update({ where: { id: msg.id }, data: { status: 'FAILED', error: (item.error ?? 'WhatsApp delivery failed').slice(0, 500) } });
        } else if ((STATUS_RANK[next] ?? 0) > (STATUS_RANK[msg.status] ?? 0)) {
          await this.prisma.db.message.update({
            where: { id: msg.id },
            data: { status: next as 'DELIVERED' | 'READ' | 'SENT', ...(next === 'DELIVERED' ? { deliveredAt: item.timestamp } : next === 'READ' ? { readAt: item.timestamp } : {}) },
          });
        }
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
    let provider: 'meta' | 'aisensy' = SETTINGS['channels.whatsapp'].default.provider;
    try {
      if (stored) provider = parseSetting('channels.whatsapp', stored.value).provider;
    } catch {
      // keep the default
    }
    const metaReady = Boolean(e.WHATSAPP_PHONE_NUMBER_ID && e.WHATSAPP_ACCESS_TOKEN && e.WHATSAPP_GRAPH_API_VERSION);
    const aisensyReady = Boolean(e.AISENSY_API_KEY);
    const ready = provider === 'aisensy' ? aisensyReady : metaReady;
    return {
      credentials: creds,
      whatsappProviders: {
        selected: provider,
        meta: { configured: metaReady, webhook: Boolean(e.WHATSAPP_APP_SECRET && e.WHATSAPP_VERIFY_TOKEN), conversations: true },
        aisensy: { configured: aisensyReady, webhook: false, conversations: false },
      },
      channels: {
        mockMode: e.CHANNELS_MOCK,
        email: creds.some((c) => c.provider === 'GOOGLE_WORKSPACE' && c.status === 'CONNECTED') && !e.CHANNELS_MOCK ? 'gmail' : e.NODE_ENV === 'production' && !e.CHANNELS_MOCK ? 'not connected' : 'mock',
        whatsapp: ready && !e.CHANNELS_MOCK ? (provider === 'aisensy' ? 'aisensy (templates only)' : 'meta cloud api') : e.NODE_ENV === 'production' && !e.CHANNELS_MOCK ? 'not configured' : 'mock',
        whatsappWebhook: provider === 'meta' && Boolean(e.WHATSAPP_APP_SECRET && e.WHATSAPP_VERIFY_TOKEN),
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
