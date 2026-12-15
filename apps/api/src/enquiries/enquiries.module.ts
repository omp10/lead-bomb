import { Body, Controller, ForbiddenException, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, Post, Query, Req, UnauthorizedException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import type { Prisma } from '@appzeto/database';
import { type ApiEnv, captureUrls, ENQUIRY_SOURCES, type FormRaw, JOB_PRIORITY, PERMISSIONS, parseIndiaMartLead, QUEUES, safeEqual } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, Public, RequirePermissions } from '../common/auth.decorators';
import { viaDeskOrNone } from '../common/desk';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPipe } from '../common/zod';
import { ENV } from '../config/env.module';
import { QueueService } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';

/**
 * Enquiries: buyers who contacted us. Three ways in besides the worker's IndiaMART pull and
 * enquiry emails: IndiaMART's Push API, a token-protected webhook (n8n, website forms) and a
 * paste box for Justdial/Sulekha messages. Everything is stored raw, then the worker routes it.
 */

const opt = (max: number) => z.string().trim().max(max).nullish();
const webhookSchema = z
  .object({
    source: z.enum(['WEBSITE', 'WEBHOOK', 'INDIAMART', 'JUSTDIAL', 'SULEKHA']).default('WEBHOOK'),
    externalId: opt(200),
    name: opt(200),
    company: opt(200),
    email: z.string().trim().email().max(254).nullish().or(z.literal('')),
    phone: opt(40),
    city: opt(100),
    state: opt(100),
    country: opt(100),
    product: opt(300),
    message: opt(4_000),
    /** Free text instead of fields: the worker extracts the details */
    text: opt(20_000),
  })
  .refine((b) => b.phone || b.email || b.text, 'Send a phone, an email or the enquiry text');

const pasteSchema = z.object({ source: z.enum(ENQUIRY_SOURCES).default('MANUAL'), text: z.string().trim().min(10).max(20_000) });
const listQuery = z.object({ status: z.string().max(20).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });

@Injectable()
export class EnquiriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly audit: AuditLogService,
    @Inject(ENV) private readonly env: ApiEnv,
  ) {}

  async receive(data: Prisma.EnquiryUncheckedCreateInput) {
    try {
      const e = await this.prisma.db.enquiry.create({ data });
      await this.queues.get(QUEUES.CONVERSATION_INBOUND).add('enquiry', { enquiryId: e.id }, { jobId: `enquiry-${e.id}`, priority: JOB_PRIORITY.CONVERSATION });
      return { id: e.id, duplicate: false };
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') return { id: null, duplicate: true };
      throw err;
    }
  }

  /** IndiaMART Push API: the body carries one lead (RESPONSE object), sometimes a list. */
  async indiamartPush(secret: string, body: unknown) {
    const expected = this.env.INDIAMART_PUSH_SECRET;
    if (!expected || !safeEqual(secret, expected)) throw new NotFoundException();
    const b = (body ?? {}) as { RESPONSE?: unknown };
    const recs = Array.isArray(b.RESPONSE) ? b.RESPONSE : b.RESPONSE && typeof b.RESPONSE === 'object' ? [b.RESPONSE] : Array.isArray(body) ? body : [body];
    let added = 0;
    for (const rec of recs.filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object').slice(0, 50)) {
      const f = parseIndiaMartLead(rec);
      if (!f.phone && !f.email) continue;
      const r = await this.receive({ source: 'INDIAMART', externalId: f.externalId, raw: rec as Prisma.InputJsonValue, name: f.name, company: f.company, email: f.email, phone: f.phone, city: f.city, state: f.state, country: f.country, product: f.product, message: f.message });
      if (!r.duplicate) added++;
    }
    return { code: 200, status: 'Success', added };
  }

  async webhook(auth: string | undefined, b: z.infer<typeof webhookSchema>) {
    const token = this.env.ENQUIRY_WEBHOOK_TOKEN;
    const given = auth?.replace(/^Bearer\s+/i, '') ?? '';
    if (!token || !given || !safeEqual(given, token)) throw new UnauthorizedException('Bad or missing token');
    const fields = b.phone || b.email ? { name: b.name, company: b.company, email: b.email || null, phone: b.phone, city: b.city, state: b.state, country: b.country, product: b.product, message: b.message } : {};
    return this.receive({ source: b.source, externalId: b.externalId ?? null, raw: { ...(b.text ? { text: b.text } : {}), ...b } as Prisma.InputJsonValue, ...fields });
  }

  async paste(input: z.infer<typeof pasteSchema>, user: AuthUser) {
    const r = await this.receive({ source: input.source, raw: { text: input.text, pastedBy: user.email } });
    await this.audit.record({ actorUserId: user.id, action: 'enquiry.paste', entityType: 'Enquiry', entityId: r.id ?? undefined, metadata: { source: input.source } });
    return r;
  }

  async list(q: z.infer<typeof listQuery>, user: AuthUser) {
    const rows = await this.prisma.db.enquiry.findMany({
      where: { ...(q.status ? { status: q.status as never } : {}), ...viaDeskOrNone(user.desk) },
      orderBy: { createdAt: 'desc' },
      take: q.limit,
      select: {
        id: true, source: true, status: true, error: true, name: true, company: true, phone: true, email: true, city: true, product: true, message: true, agentKey: true, createdAt: true, raw: true,
        lead: { select: { id: true, temperature: true, company: { select: { name: true } } } },
      },
    });
    return rows.map(({ raw, ...e }) => ({ ...e, referredBy: e.source === 'REFERRAL' ? ((raw as Partial<FormRaw> | null)?.referrer ?? null) : null }));
  }

  async retry(id: string, user: AuthUser) {
    const e = await this.prisma.db.enquiry.findUnique({ where: { id } });
    if (!e) throw new NotFoundException('Enquiry not found');
    if (!['FAILED', 'IGNORED'].includes(e.status)) throw new ForbiddenException('Only failed or ignored enquiries can be retried');
    await this.prisma.db.enquiry.update({ where: { id }, data: { status: 'RECEIVED', error: null } });
    await this.queues.get(QUEUES.CONVERSATION_INBOUND).add('enquiry', { enquiryId: id }, { jobId: `enquiry-${id}-retry-${Date.now()}`, priority: JOB_PRIORITY.CONVERSATION });
    await this.audit.record({ actorUserId: user.id, action: 'enquiry.retry', entityType: 'Enquiry', entityId: id });
    return { queued: true };
  }

  /** What is connected, for Setup → Integrations. The push address holds a secret: admins only. */
  async sources(user: AuthUser) {
    const admin = user.permissions.includes(PERMISSIONS.SETTINGS_MANAGE);
    const cursor = (await this.prisma.db.systemSetting.findUnique({ where: { key: 'indiamart.cursor' } }))?.value as { lastPullAt?: string; lastError?: string | null; lastCount?: number } | undefined;
    const base = this.env.API_PUBLIC_URL.replace(/\/+$/, '');
    const counts = await this.prisma.db.enquiry.groupBy({ by: ['source'], where: { createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) } }, _count: { _all: true } });
    return {
      indiamart: {
        pullConfigured: Boolean(this.env.INDIAMART_CRM_KEY),
        pushConfigured: Boolean(this.env.INDIAMART_PUSH_SECRET),
        pushUrl: admin && this.env.INDIAMART_PUSH_SECRET ? `${base}/api/v1/webhooks/indiamart/${this.env.INDIAMART_PUSH_SECRET}` : null,
        lastPullAt: cursor?.lastPullAt ?? null,
        lastError: cursor?.lastError ?? null,
        lastCount: cursor?.lastCount ?? null,
      },
      webhook: { configured: Boolean(this.env.ENQUIRY_WEBHOOK_TOKEN), url: `${base}/api/v1/webhooks/enquiries` },
      instagram: { configured: Boolean(this.env.INSTAGRAM_ACCESS_TOKEN && this.env.INSTAGRAM_BUSINESS_ID && this.env.INSTAGRAM_GRAPH_API_VERSION) },
      capture: captureUrls(base),
      last30Days: Object.fromEntries(counts.map((c) => [c.source, c._count._all])),
    };
  }
}

@Controller()
export class EnquiriesController {
  constructor(private readonly enquiries: EnquiriesService) {}

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @HttpCode(200)
  @Post('webhooks/indiamart/:secret')
  indiamart(@Param('secret') secret: string, @Body() body: unknown) {
    return this.enquiries.indiamartPush(secret, body);
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @HttpCode(202)
  @Post('webhooks/enquiries')
  webhook(@Req() req: Request, @Body(new ZodPipe(webhookSchema)) body: z.infer<typeof webhookSchema>) {
    return this.enquiries.webhook(req.headers.authorization, body);
  }

  @Get('enquiries')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  list(@Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>, @CurrentUser() user: AuthUser) {
    return this.enquiries.list(q, user);
  }

  @Get('enquiries/sources')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  sources(@CurrentUser() user: AuthUser) {
    return this.enquiries.sources(user);
  }

  @Post('enquiries')
  @RequirePermissions(PERMISSIONS.LEADS_WRITE)
  paste(@Body(new ZodPipe(pasteSchema)) body: z.infer<typeof pasteSchema>, @CurrentUser() user: AuthUser) {
    return this.enquiries.paste(body, user);
  }

  @Post('enquiries/:id/retry')
  @RequirePermissions(PERMISSIONS.LEADS_WRITE)
  retry(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.enquiries.retry(id, user);
  }
}

@Module({ controllers: [EnquiriesController], providers: [EnquiriesService], exports: [EnquiriesService] })
export class EnquiriesModule {}
