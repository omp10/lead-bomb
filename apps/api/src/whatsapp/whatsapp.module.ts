import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { campaignResults, enrollAudience, type OptInPerson, type Prisma, recordOptIn, templatesLast24h, whatsappAudience, whatsappConfig } from '@appzeto/database';
import { listMetaTemplates, type ProviderTemplate, WatiChannel } from '@appzeto/integrations';
import { type ApiEnv, type Desk, JOB_PRIORITY, normalizePhone, OPT_IN_METHODS, type OptInMethod, parseSetting, PERMISSIONS, PROVIDER_CHATS, PROVIDER_NAME, QUEUES, SETTINGS, templateBlanks, templateVariableSchema, type WhatsAppProvider } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { AuditLogService } from '../common/audit-log.service';
import { onDesk } from '../common/desk';
import { ZodPipe } from '../common/zod';
import { ENV } from '../config/env.module';
import { QueueService } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';

/**
 * The WhatsApp page: templates, people who agreed, campaigns and their results. The messages
 * themselves go out from the worker (messaging/whatsapp.ts), which checks every rule again.
 */

const variables = z.array(templateVariableSchema).max(20);
const campaignSchema = z.object({
  name: z.string().trim().min(1).max(120),
  templateId: z.string().min(1).max(40),
  variables,
  followUpTemplateId: z.string().min(1).max(40).nullable().default(null),
  followUpVariables: variables.default([]),
  followUpAfterDays: z.number().int().min(1).max(30).default(3),
  agentKey: z.string().max(80).nullable().default(null),
  autoEnroll: z.boolean().default(false),
  dailyLimit: z.number().int().min(1).max(10_000).default(50),
});
const changeSchema = z.object({ dailyLimit: z.number().int().min(1).max(10_000).optional(), autoEnroll: z.boolean().optional() });
const manualTemplateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  language: z.string().trim().regex(/^[a-z]{2,3}(_[A-Za-z]{2,4})?$/, 'Use a code such as en or hi'),
  category: z.enum(['MARKETING', 'UTILITY']),
  body: z.string().trim().min(5).max(1_024),
});
const openingSchema = z.object({ templateId: z.string().min(1).max(40).nullable(), variables: variables.default([]) });
const optInSchema = z.object({
  method: z.enum(Object.keys(OPT_IN_METHODS) as [OptInMethod, ...OptInMethod[]]),
  /** Where the proof is: the event, form or list, in words someone can check later */
  proof: z.string().trim().min(5, 'Say where and how they agreed').max(100),
  agreedOn: z.iso.date(),
  /** The person importing confirms it */
  confirmed: z.literal(true),
  agentKey: z.string().max(80).nullable().default(null),
  people: z
    .array(z.object({ phone: z.string().max(30), name: z.string().max(120).nullish(), company: z.string().max(200).nullish(), city: z.string().max(80).nullish(), email: z.string().max(200).nullish(), website: z.string().max(300).nullish() }))
    .min(1)
    .max(1_000),
});
const audienceQuery = z.object({ agentKey: z.string().max(80).optional() });
const listQuery = z.object({ search: z.string().trim().max(80).optional(), page: z.coerce.number().int().min(1).default(1) });

const PAGE = 50;
const deskOf = (u: AuthUser): Desk => u.desk ?? 'india';

@Injectable()
export class WhatsAppService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly audit: AuditLogService,
    @Inject(ENV) private readonly env: ApiEnv,
  ) {}

  private async provider(): Promise<WhatsAppProvider> {
    const row = await this.prisma.db.systemSetting.findUnique({ where: { key: 'channels.whatsapp' } });
    try {
      if (row) return parseSetting('channels.whatsapp', row.value).provider;
    } catch {
      /* keep the default */
    }
    return SETTINGS['channels.whatsapp'].default.provider;
  }

  private connected(p: WhatsAppProvider) {
    const e = this.env;
    return p === 'meta' ? Boolean(e.WHATSAPP_PHONE_NUMBER_ID && e.WHATSAPP_ACCESS_TOKEN && e.WHATSAPP_GRAPH_API_VERSION) : p === 'wati' ? Boolean(e.WATI_API_URL && e.WATI_API_TOKEN) : Boolean(e.AISENSY_API_KEY);
  }

  private receives(p: WhatsAppProvider) {
    return p === 'meta' ? Boolean(this.env.WHATSAPP_APP_SECRET && this.env.WHATSAPP_VERIFY_TOKEN) : p === 'wati' ? Boolean(this.env.WATI_WEBHOOK_SECRET) : false;
  }

  private canList(p: WhatsAppProvider) {
    return this.connected(p) && (p === 'wati' || (p === 'meta' && Boolean(this.env.WHATSAPP_BUSINESS_ACCOUNT_ID)));
  }

  async overview(user: AuthUser) {
    const provider = await this.provider();
    const desk = deskOf(user);
    const since = new Date(Date.now() - 30 * 86_400_000);
    const lead = onDesk(desk);
    const [people, cfg, sent24h, policyRow, byStatus, inbound, stopped, agents] = await Promise.all([
      whatsappAudience(this.prisma.db, { desk }),
      whatsappConfig(this.prisma.db),
      templatesLast24h(this.prisma.db),
      this.prisma.db.systemSetting.findUnique({ where: { key: 'outreach.policy' } }),
      this.prisma.db.message.groupBy({ by: ['status'], where: { direction: 'OUTBOUND', createdAt: { gte: since }, conversation: { channel: 'WHATSAPP', lead } }, _count: { _all: true } }),
      this.prisma.db.conversation.count({ where: { channel: 'WHATSAPP', lead, lastInboundAt: { gte: since } } }),
      this.prisma.db.contact.count({ where: { consentStatus: 'WITHDRAWN', phoneE164: { not: null }, consentAt: { gte: since }, company: { leads: { some: lead } } } }),
      this.prisma.db.salesAgent.findMany({ orderBy: { sortOrder: 'asc' }, select: { key: true, name: true } }),
    ]);
    const n = (...s: string[]) => byStatus.filter((x) => s.includes(x.status)).reduce((t, x) => t + x._count._all, 0);
    return {
      provider,
      providerName: PROVIDER_NAME[provider],
      connected: this.connected(provider),
      receives: this.receives(provider),
      chats: PROVIDER_CHATS[provider],
      canListTemplates: this.canList(provider),
      testMode: this.env.CHANNELS_MOCK || (this.env.NODE_ENV !== 'production' && !this.connected(provider)),
      config: cfg,
      opening: policyRow ? parseSetting('outreach.policy', policyRow.value).whatsappTemplate : null,
      optedIn: people.length,
      templatesToday: sent24h,
      last30Days: { sent: n('SENT', 'DELIVERED', 'READ'), delivered: n('DELIVERED', 'READ'), read: n('READ'), failed: n('FAILED'), waiting: n('QUEUED', 'PENDING_APPROVAL'), chatsWithReply: inbound, stopped },
      agents,
      methods: Object.entries(OPT_IN_METHODS).map(([value, label]) => ({ value, label })),
    };
  }

  /* ───────────── Templates ───────────── */

  async templates() {
    return this.prisma.db.whatsAppTemplate.findMany({ where: { provider: await this.provider() }, orderBy: [{ status: 'asc' }, { name: 'asc' }] });
  }

  async syncTemplates(user: AuthUser) {
    const provider = await this.provider();
    const e = this.env;
    if (!this.connected(provider)) throw new ConflictException(`${PROVIDER_NAME[provider]} is not connected yet`);
    if (provider === 'aisensy') throw new ConflictException('AiSensy does not share its template list. Add each campaign by hand.');
    if (!this.canList(provider)) throw new ConflictException('The WhatsApp Business Account id is missing on the server (WHATSAPP_BUSINESS_ACCOUNT_ID)');
    let found: ProviderTemplate[];
    try {
      found =
        provider === 'wati'
          ? await new WatiChannel({ baseUrl: e.WATI_API_URL!, token: e.WATI_API_TOKEN! }).listTemplates()
          : await listMetaTemplates({ businessAccountId: e.WHATSAPP_BUSINESS_ACCOUNT_ID!, accessToken: e.WHATSAPP_ACCESS_TOKEN!, graphVersion: e.WHATSAPP_GRAPH_API_VERSION! });
    } catch (err) {
      throw new ConflictException(`${PROVIDER_NAME[provider]} did not give the list: ${(err as Error).message}`.slice(0, 300));
    }
    for (const t of found) {
      const data = { category: t.category, status: t.status, body: t.body, blanks: templateBlanks(t.body), namedBlanks: t.namedBlanks, buttons: t.buttons, quality: t.quality, unusable: t.unusable };
      await this.prisma.db.whatsAppTemplate.upsert({ where: { provider_name_language: { provider, name: t.name, language: t.language } }, create: { provider, name: t.name, language: t.language, ...data }, update: data });
    }
    const gone = await this.prisma.db.whatsAppTemplate.updateMany({ where: { provider, status: { not: 'DELETED' }, NOT: { OR: found.map((t) => ({ name: t.name, language: t.language })) } }, data: { status: 'DELETED' } });
    await this.audit.record({ actorUserId: user.id, action: 'whatsapp.templates_sync', metadata: { provider, found: found.length, gone: gone.count } });
    return { found: found.length, approved: found.filter((t) => t.status === 'APPROVED').length };
  }

  /** AiSensy only: the person copies the approved text, because AiSensy has no way to read it. */
  async addTemplate(b: z.infer<typeof manualTemplateSchema>, user: AuthUser) {
    const provider = await this.provider();
    if (provider !== 'aisensy' && this.connected(provider)) throw new ConflictException(`Templates come from ${PROVIDER_NAME[provider]}: use Refresh`);
    const data = { category: b.category, status: 'APPROVED', body: b.body, blanks: templateBlanks(b.body), namedBlanks: false, buttons: [], unusable: null };
    const t = await this.prisma.db.whatsAppTemplate.upsert({ where: { provider_name_language: { provider, name: b.name, language: b.language } }, create: { provider, name: b.name, language: b.language, ...data }, update: data });
    await this.audit.record({ actorUserId: user.id, action: 'whatsapp.template_add', entityType: 'WhatsAppTemplate', entityId: t.id });
    return t;
  }

  private async usable(id: string, vars: string[]) {
    const t = await this.prisma.db.whatsAppTemplate.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Template not found');
    if (t.status !== 'APPROVED') throw new ConflictException(`"${t.name}" is ${t.status.toLowerCase()}, not approved by WhatsApp`);
    if (t.unusable) throw new ConflictException(`"${t.name}" cannot be used here: ${t.unusable}`);
    if (t.category === 'AUTHENTICATION') throw new ConflictException('A login-code template cannot open a sales chat');
    if (t.provider !== (await this.provider())) throw new ConflictException(`"${t.name}" belongs to ${PROVIDER_NAME[t.provider as WhatsAppProvider] ?? t.provider}, which is not in use`);
    if (t.blanks.length !== vars.length) throw new BadRequestException(`"${t.name}" has ${t.blanks.length} blanks; choose what fills each one`);
    return t;
  }

  /** The template used after a phone call and when someone writes outside the 24 hours. */
  async setOpening(b: z.infer<typeof openingSchema>, user: AuthUser) {
    const t = b.templateId ? await this.usable(b.templateId, b.variables) : null;
    const row = await this.prisma.db.systemSetting.findUnique({ where: { key: 'outreach.policy' } });
    const policy = row ? parseSetting('outreach.policy', row.value) : SETTINGS['outreach.policy'].default;
    const value = { ...policy, whatsappTemplate: t ? { name: t.name, language: t.language, variables: b.variables } : null } as unknown as Prisma.InputJsonValue;
    await this.prisma.db.systemSetting.upsert({ where: { key: 'outreach.policy' }, create: { key: 'outreach.policy', value, updatedById: user.id }, update: { value, updatedById: user.id } });
    await this.audit.record({ actorUserId: user.id, action: 'whatsapp.opening_template', metadata: { template: t?.name ?? null } });
    return { saved: true };
  }

  /* ───────────── People who agreed ───────────── */

  async audience(agentKey: string | undefined, user: AuthUser) {
    const people = await whatsappAudience(this.prisma.db, { desk: deskOf(user), agentKey });
    return { count: people.length, example: people[0] ? { fullName: people[0].fullName, companyName: people[0].companyName, city: people[0].city } : null };
  }

  async optIns(q: z.infer<typeof listQuery>, user: AuthUser) {
    const where: Prisma.ContactWhereInput = {
      consentStatus: { in: ['GRANTED', 'WITHDRAWN'] },
      phoneE164: { not: null },
      company: { leads: { some: { ...onDesk(deskOf(user)), ...(user.permissions.includes(PERMISSIONS.LEADS_READ_ALL) ? {} : { assignedToId: user.id }) } } },
      ...(q.search ? { OR: [{ fullName: { contains: q.search, mode: 'insensitive' } }, { phoneE164: { contains: q.search.replace(/[^\d]/g, '') || '—' } }, { company: { name: { contains: q.search, mode: 'insensitive' } } }] } : {}),
    };
    const [total, items] = await Promise.all([
      this.prisma.db.contact.count({ where }),
      this.prisma.db.contact.findMany({
        where,
        orderBy: { consentAt: { sort: 'desc', nulls: 'last' } },
        skip: (q.page - 1) * PAGE,
        take: PAGE,
        select: { id: true, fullName: true, phoneE164: true, consentStatus: true, consentSource: true, consentAt: true, company: { select: { name: true, leads: { select: { id: true }, orderBy: { updatedAt: 'desc' }, take: 1 } } } },
      }),
    ]);
    return { total, page: q.page, pageSize: PAGE, items: items.map(({ company, ...c }) => ({ ...c, companyName: company.name, leadId: company.leads[0]?.id ?? null })) };
  }

  async importOptIns(b: z.infer<typeof optInSchema>, user: AuthUser) {
    const agreedOn = new Date(`${b.agreedOn}T00:00:00Z`);
    if (agreedOn.getTime() > Date.now()) throw new BadRequestException('The day they agreed cannot be in the future');
    const campaign = b.agentKey
      ? await this.prisma.db.campaign.findFirst({ where: { agent: { key: b.agentKey }, status: { in: ['ACTIVE', 'PAUSED'] } }, orderBy: [{ status: 'asc' }, { createdAt: 'asc' }], select: { id: true } })
      : null;
    if (b.agentKey && !campaign) throw new BadRequestException('That agent has no active campaign to add people to');
    const out = { added: 0, updated: 0, blocked: 0, problems: [] as { row: number; reason: string }[] };
    const seen = new Set<string>();
    for (const [i, p] of b.people.entries()) {
      const phoneE164 = normalizePhone(p.phone);
      if (!phoneE164) {
        out.problems.push({ row: i + 1, reason: `"${p.phone}" is not a full phone number` });
        continue;
      }
      if (seen.has(phoneE164)) continue;
      seen.add(phoneE164);
      const person: OptInPerson = { ...p, phoneE164, email: p.email && /^\S+@\S+\.\S+$/.test(p.email) ? p.email : null };
      try {
        const r = await recordOptIn(this.prisma.db, person, { method: b.method, detail: b.proof, agreedOn, recordedBy: user.email, campaignId: campaign?.id });
        out[r.status]++;
        if (r.needsResearch) await this.queues.get(QUEUES.RESEARCH).add('research', { companyId: r.companyId, leadId: r.leadId, campaignId: campaign?.id }, { jobId: `research-${r.leadId}`, priority: JOB_PRIORITY.RESEARCH });
      } catch (err) {
        out.problems.push({ row: i + 1, reason: (err as Error).message.slice(0, 150) });
      }
    }
    await this.audit.record({ actorUserId: user.id, action: 'whatsapp.opt_in_import', metadata: { method: b.method, proof: b.proof, agreedOn: b.agreedOn, rows: b.people.length, added: out.added, updated: out.updated, blocked: out.blocked, problems: out.problems.length } });
    return out;
  }

  /* ───────────── Campaigns ───────────── */

  private async mine(id: string, user: AuthUser) {
    const c = await this.prisma.db.whatsAppCampaign.findFirst({ where: { id, ...(user.desk ? { desk: user.desk } : {}) }, include: { template: true, followUpTemplate: true } });
    if (!c) throw new NotFoundException('Campaign not found');
    return c;
  }

  async campaigns(user: AuthUser) {
    const rows = await this.prisma.db.whatsAppCampaign.findMany({
      where: { desk: deskOf(user) },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { template: { select: { name: true, language: true, body: true, status: true } }, followUpTemplate: { select: { name: true } } },
    });
    const results = new Map((await campaignResults(this.prisma.db, rows.map((r) => r.id))).map((r) => [r.campaignId, r]));
    return rows.map((r) => ({ ...r, results: results.get(r.id) ?? null }));
  }

  async create(b: z.infer<typeof campaignSchema>, user: AuthUser) {
    await this.usable(b.templateId, b.variables);
    if (b.followUpTemplateId) await this.usable(b.followUpTemplateId, b.followUpVariables);
    if (b.agentKey && !(await this.prisma.db.salesAgent.count({ where: { key: b.agentKey } }))) throw new BadRequestException('Agent not found');
    const c = await this.prisma.db.whatsAppCampaign.create({ data: { ...b, followUpVariables: b.followUpTemplateId ? b.followUpVariables : [], desk: deskOf(user), createdById: user.id } });
    await this.audit.record({ actorUserId: user.id, action: 'whatsapp.campaign_create', entityType: 'WhatsAppCampaign', entityId: c.id, metadata: { name: c.name } });
    return c;
  }

  async change(id: string, b: z.infer<typeof changeSchema>, user: AuthUser) {
    const c = await this.mine(id, user);
    const next = await this.prisma.db.whatsAppCampaign.update({ where: { id: c.id }, data: b });
    await this.audit.record({ actorUserId: user.id, action: 'whatsapp.campaign_change', entityType: 'WhatsAppCampaign', entityId: id, metadata: b });
    return next;
  }

  /** Starting is the approval: the person has seen the text and the number of people. */
  async start(id: string, user: AuthUser) {
    const c = await this.mine(id, user);
    if (c.status === 'ACTIVE') throw new ConflictException('It is already running');
    if (c.status === 'DONE') throw new ConflictException('It is finished. Make a new one.');
    const provider = await this.provider();
    if (!this.connected(provider) && !this.env.CHANNELS_MOCK && this.env.NODE_ENV === 'production') throw new ConflictException(`WhatsApp is not connected: ${PROVIDER_NAME[provider]} has no keys yet`);
    await this.usable(c.templateId, c.variables);
    if (c.followUpTemplateId) await this.usable(c.followUpTemplateId, c.followUpVariables);
    const added = await enrollAudience(this.prisma.db, c);
    const people = await this.prisma.db.whatsAppCampaignRecipient.count({ where: { campaignId: id, status: 'WAITING' } });
    if (!people && !c.autoEnroll) throw new ConflictException('Nobody on this list has agreed to WhatsApp messages yet');
    const r = await this.prisma.db.whatsAppCampaign.updateMany({ where: { id, status: c.status }, data: { status: 'ACTIVE', pausedReason: null, startedAt: c.startedAt ?? new Date() } });
    if (!r.count) throw new ConflictException('Someone else just changed it');
    await this.audit.record({ actorUserId: user.id, action: 'whatsapp.campaign_start', entityType: 'WhatsAppCampaign', entityId: id, metadata: { people, added } });
    return { started: true, people };
  }

  async pause(id: string, user: AuthUser) {
    await this.mine(id, user);
    const r = await this.prisma.db.whatsAppCampaign.updateMany({ where: { id, status: 'ACTIVE' }, data: { status: 'PAUSED', pausedReason: null } });
    if (!r.count) throw new ConflictException('It is not running');
    await this.audit.record({ actorUserId: user.id, action: 'whatsapp.campaign_pause', entityType: 'WhatsAppCampaign', entityId: id });
    return { paused: true };
  }

  async remove(id: string, user: AuthUser) {
    const c = await this.mine(id, user);
    if (c.status !== 'DRAFT') throw new ConflictException('Only a campaign that never started can be deleted');
    await this.prisma.db.whatsAppCampaign.delete({ where: { id } });
    await this.audit.record({ actorUserId: user.id, action: 'whatsapp.campaign_delete', entityType: 'WhatsAppCampaign', entityId: id, metadata: { name: c.name } });
    return { deleted: true };
  }

  async recipients(id: string, page: number, user: AuthUser) {
    await this.mine(id, user);
    const where: Prisma.WhatsAppCampaignRecipientWhereInput = { campaignId: id, ...(user.permissions.includes(PERMISSIONS.LEADS_READ_ALL) ? {} : { lead: { assignedToId: user.id } }) };
    const [total, rows] = await Promise.all([
      this.prisma.db.whatsAppCampaignRecipient.count({ where }),
      this.prisma.db.whatsAppCampaignRecipient.findMany({
        where,
        orderBy: [{ queuedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'asc' }],
        skip: (page - 1) * PAGE,
        take: PAGE,
        select: {
          id: true, phoneE164: true, status: true, skipReason: true,
          contact: { select: { fullName: true } },
          lead: { select: { id: true, temperature: true, company: { select: { name: true } } } },
          message: { select: { status: true, error: true, sentAt: true, conversation: { select: { id: true, lastInboundAt: true } } } },
        },
      }),
    ]);
    return {
      total,
      page,
      pageSize: PAGE,
      items: rows.map((r) => ({
        id: r.id,
        name: r.contact.fullName,
        companyName: r.lead.company.name,
        phone: r.phoneE164,
        temperature: r.lead.temperature,
        status: r.status === 'QUEUED' ? (r.message?.status ?? 'SKIPPED') : r.status,
        reason: r.skipReason ?? r.message?.error ?? null,
        replied: Boolean(r.message?.sentAt && r.message.conversation.lastInboundAt && r.message.conversation.lastInboundAt > r.message.sentAt),
        sentAt: r.message?.sentAt ?? null,
        conversationId: r.message?.conversation.id ?? null,
        leadId: r.lead.id,
      })),
    };
  }
}

@Controller('whatsapp')
export class WhatsAppController {
  constructor(private readonly wa: WhatsAppService) {}

  @Get('overview')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_READ)
  overview(@CurrentUser() user: AuthUser) {
    return this.wa.overview(user);
  }

  @Get('templates')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_READ)
  templates() {
    return this.wa.templates();
  }

  @Post('templates/sync')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  sync(@CurrentUser() user: AuthUser) {
    return this.wa.syncTemplates(user);
  }

  @Post('templates')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  addTemplate(@Body(new ZodPipe(manualTemplateSchema)) body: z.infer<typeof manualTemplateSchema>, @CurrentUser() user: AuthUser) {
    return this.wa.addTemplate(body, user);
  }

  @Put('opening-template')
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  opening(@Body(new ZodPipe(openingSchema)) body: z.infer<typeof openingSchema>, @CurrentUser() user: AuthUser) {
    return this.wa.setOpening(body, user);
  }

  @Get('audience')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_READ)
  audience(@Query(new ZodPipe(audienceQuery)) q: z.infer<typeof audienceQuery>, @CurrentUser() user: AuthUser) {
    return this.wa.audience(q.agentKey, user);
  }

  @Get('opt-ins')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  optIns(@Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>, @CurrentUser() user: AuthUser) {
    return this.wa.optIns(q, user);
  }

  @Post('opt-ins')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  importOptIns(@Body(new ZodPipe(optInSchema)) body: z.infer<typeof optInSchema>, @CurrentUser() user: AuthUser) {
    return this.wa.importOptIns(body, user);
  }

  @Get('campaigns')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_READ)
  campaigns(@CurrentUser() user: AuthUser) {
    return this.wa.campaigns(user);
  }

  @Post('campaigns')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  create(@Body(new ZodPipe(campaignSchema)) body: z.infer<typeof campaignSchema>, @CurrentUser() user: AuthUser) {
    return this.wa.create(body, user);
  }

  @Patch('campaigns/:id')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  change(@Param('id') id: string, @Body(new ZodPipe(changeSchema)) body: z.infer<typeof changeSchema>, @CurrentUser() user: AuthUser) {
    return this.wa.change(id, body, user);
  }

  /** Sends real messages: needs the same right as approving them one by one. */
  @Post('campaigns/:id/start')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE, PERMISSIONS.APPROVALS_DECIDE)
  start(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.wa.start(id, user);
  }

  @Post('campaigns/:id/pause')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  pause(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.wa.pause(id, user);
  }

  @Delete('campaigns/:id')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.wa.remove(id, user);
  }

  @Get('campaigns/:id/people')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_READ)
  people(@Param('id') id: string, @Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>, @CurrentUser() user: AuthUser) {
    return this.wa.recipients(id, q.page, user);
  }
}

@Module({ controllers: [WhatsAppController], providers: [WhatsAppService] })
export class WhatsAppModule {}
