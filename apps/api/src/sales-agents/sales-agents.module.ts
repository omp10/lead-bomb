import type { AiService } from '@appzeto/ai';
import { Body, ConflictException, Controller, Get, Inject, Injectable, Module, NotFoundException, Param, Post, Put } from '@nestjs/common';
import { deskSql, Prisma } from '@appzeto/database';
import { campaignDesks, type Desk, HOME_COUNTRY, isInternational, marketFor, MARKETS, PERMISSIONS } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPipe } from '../common/zod';
import { AI_SERVICE } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';

/**
 * Vertical sales agents (food, quick commerce, ...): their playbooks, desk switches and
 * results. The worker reads the playbook on every discovery, scoring, email and reply.
 */

const lines = (max: number, len = 300) => z.array(z.string().trim().min(1).max(len)).max(max);

const updateSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500),
    enabledIndia: z.boolean(),
    enabledInternational: z.boolean(),
    targetProfile: z.string().trim().min(10).max(1_500),
    industries: lines(30, 80),
    searchQueries: lines(40, 120),
    buyingSignals: lines(30),
    disqualifiers: lines(30),
    openingAngle: z.string().trim().min(10).max(600),
    painPoints: lines(20),
    qualifyingQuestions: lines(15),
    objections: lines(20, 600).refine((xs) => xs.every((x) => x.split('=>').length === 2), 'Write each objection as: objection => approved answer'),
    tone: z.string().trim().max(300).nullable(),
    offeringSlugs: lines(10, 80),
  })
  .partial();

const createSchema = z.object({
  name: z.string().trim().min(2).max(60),
  targetProfile: z.string().trim().min(10).max(1_500),
  openingAngle: z.string().trim().min(10).max(600),
  industries: lines(30, 80).min(1),
  offeringSlugs: lines(10, 80),
});

/** What the AI adds to the answers the user gave. */
const draftSchema = z.object({
  description: z.string(),
  searchQueries: z.array(z.string()),
  buyingSignals: z.array(z.string()),
  disqualifiers: z.array(z.string()),
  painPoints: z.array(z.string()),
  qualifyingQuestions: z.array(z.string()),
});
const DRAFT_INSTRUCTIONS = `You prepare a sales playbook for {{company}}, {{about}}.
From the target customers, opening angle and products given, write:
- description: one sentence on who this agent sells to and why.
- searchQueries: 6 short Google-style searches that find such businesses, each containing the literal text {city}.
- buyingSignals: 5 pieces of public evidence that a business needs this now.
- disqualifiers: 3 kinds of business to drop.
- painPoints: 4 problems this solves.
- qualifyingQuestions: 5 short questions, one thing each, ending with budget and timing.
Never state prices, guarantees, client names or figures that were not given.`;

const campaignSchema = z.object({
  country: z.string().trim().min(2).max(60),
  cities: z.array(z.string().trim().min(1).max(60)).min(1).max(100),
  dailyResearchLimit: z.number().int().min(1).max(200).default(20),
  dailyOutreachLimit: z.number().int().min(0).max(100).default(10),
});

const statsSql = (desk?: Desk) => Prisma.sql`
  SELECT c."agentId" AS "agentId",
         COUNT(l.id)::int AS leads,
         COUNT(l.id) FILTER (WHERE l."createdAt" > now() - interval '7 days')::int AS "leads7d",
         COUNT(l.id) FILTER (WHERE l.stage = 'QUALIFIED')::int AS qualified,
         COUNT(l.id) FILTER (WHERE l.stage IN ('CONTACTED','ENGAGED','NURTURING','MEETING_BOOKED','CONVERTED'))::int AS contacted,
         COUNT(l.id) FILTER (WHERE l.stage IN ('ENGAGED','MEETING_BOOKED','CONVERTED'))::int AS replied,
         COUNT(l.id) FILTER (WHERE l.stage IN ('MEETING_BOOKED','CONVERTED'))::int AS meetings,
         COUNT(l.id) FILTER (WHERE l.temperature = 'HOT')::int AS hot
  FROM "Campaign" c JOIN "Lead" l ON l."campaignId" = c.id JOIN "Company" co ON co.id = l."companyId"
  WHERE c."agentId" IS NOT NULL AND l.stage <> 'DISQUALIFIED' ${desk ? Prisma.sql`AND ${deskSql(desk)}` : Prisma.empty}
  GROUP BY c."agentId"`;

interface Stats { leads: number; leads7d: number; qualified: number; contacted: number; replied: number; meetings: number; hot: number }
const EMPTY: Stats = { leads: 0, leads7d: 0, qualified: 0, contacted: 0, replied: 0, meetings: 0, hot: 0 };

@Injectable()
export class SalesAgentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    @Inject(AI_SERVICE) private readonly ai: AiService,
  ) {}

  async list(user: AuthUser) {
    const [agents, stats, offerings] = await Promise.all([
      this.prisma.db.salesAgent.findMany({
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        include: { campaigns: { select: { id: true, name: true, status: true, countries: true, cities: true }, orderBy: { createdAt: 'asc' } } },
      }),
      this.prisma.db.$queryRaw<(Stats & { agentId: string })[]>(statsSql(user.desk)),
      this.prisma.db.offering.findMany({ where: { isActive: true }, select: { slug: true, name: true }, orderBy: { sortOrder: 'asc' } }),
    ]);
    const byAgent = new Map(stats.map((s) => [s.agentId, s]));
    return {
      offerings,
      markets: Object.values(MARKETS).map((m) => ({ code: m.code, name: m.name, flag: m.flag })),
      agents: agents.map((a) => ({
        ...a,
        stats: { ...EMPTY, ...byAgent.get(a.id) },
        campaigns: a.campaigns.filter((c) => !user.desk || campaignDesks(c.countries).includes(user.desk)).map((c) => ({ ...c, market: marketFor(c.countries[0]) ? { code: marketFor(c.countries[0])!.code, flag: marketFor(c.countries[0])!.flag } : null })),
      })),
    };
  }

  async get(key: string) {
    const agent = await this.prisma.db.salesAgent.findUnique({ where: { key } });
    if (!agent) throw new NotFoundException('Sales agent not found');
    return agent;
  }

  /** Starts a new vertical from a few answers; the AI fills in the rest of the playbook for review. */
  async create(input: z.infer<typeof createSchema>, user: AuthUser) {
    const key = input.name.toLowerCase().replace(/ agent$/, '').normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
    if (!key) throw new ConflictException('Use a name with English letters or numbers');
    if (await this.prisma.db.salesAgent.findUnique({ where: { key } })) throw new ConflictException('An agent with this name already exists');
    const offerings = await this.prisma.db.offering.findMany({ where: { slug: { in: input.offeringSlugs } }, select: { name: true, summary: true } });
    if (offerings.length !== new Set(input.offeringSlugs).size) throw new ConflictException('Unknown offering in the list');
    const basic = {
      description: input.targetProfile.slice(0, 500),
      searchQueries: input.industries.slice(0, 10).map((i) => `${i} in {city}`),
      buyingSignals: [] as string[],
      disqualifiers: [] as string[],
      painPoints: [] as string[],
      qualifyingQuestions: [] as string[],
    };
    let draft = basic;
    let drafted = false;
    if (!this.ai.isMock) {
      try {
        const r = await this.ai.structured({
          route: 'standard',
          operation: 'sales_agent.draft',
          instructions: DRAFT_INSTRUCTIONS,
          input: `Agent: ${input.name}\nTarget customers: ${input.targetProfile}\nBusiness types: ${input.industries.join(', ')}\nOpening angle: ${input.openingAngle}\nProducts:\n${offerings.map((o) => `- ${o.name}: ${o.summary}`).join('\n') || '(none chosen)'}`,
          schema: draftSchema,
          schemaName: 'sales_playbook',
          maxOutputTokens: 1_200,
        });
        const clip = (xs: string[], n: number, len = 300) => xs.map((x) => x.trim().slice(0, len)).filter(Boolean).slice(0, n);
        const searches = clip(r.data.searchQueries, 20, 120).filter((q) => q.includes('{city}'));
        draft = {
          description: r.data.description.trim().slice(0, 500) || basic.description,
          searchQueries: searches.length ? searches : basic.searchQueries,
          buyingSignals: clip(r.data.buyingSignals, 10),
          disqualifiers: clip(r.data.disqualifiers, 10),
          painPoints: clip(r.data.painPoints, 10),
          qualifyingQuestions: clip(r.data.qualifyingQuestions, 10),
        };
        drafted = true;
      } catch {
        // Budget reached or the provider failed: the agent is still created and can be completed by hand.
      }
    }
    const last = await this.prisma.db.salesAgent.aggregate({ _max: { sortOrder: true } });
    const agent = await this.prisma.db.salesAgent.create({
      data: {
        ...draft,
        key,
        name: input.name,
        targetProfile: input.targetProfile,
        openingAngle: input.openingAngle,
        industries: input.industries,
        offeringSlugs: input.offeringSlugs,
        objections: [],
        tone: null,
        enabledIndia: true,
        enabledInternational: false,
        sortOrder: (last._max.sortOrder ?? 0) + 10,
      },
    });
    await this.audit.record({ actorUserId: user.id, action: 'sales_agent.create', entityType: 'SalesAgent', entityId: agent.id, metadata: { key, drafted } });
    return { key, drafted };
  }

  async update(key: string, input: z.infer<typeof updateSchema>, user: AuthUser) {
    const agent = await this.get(key);
    if (input.offeringSlugs?.length) {
      const known = await this.prisma.db.offering.count({ where: { slug: { in: input.offeringSlugs } } });
      if (known !== new Set(input.offeringSlugs).size) throw new ConflictException('Unknown offering in the list');
    }
    const updated = await this.prisma.db.salesAgent.update({ where: { id: agent.id }, data: input });
    await this.audit.record({ actorUserId: user.id, action: 'sales_agent.update', entityType: 'SalesAgent', entityId: agent.id, metadata: { key, fields: Object.keys(input) } });
    return updated;
  }

  /** One-click campaign for this agent in a market: its industries, products and the market's hours. */
  async createCampaign(key: string, input: z.infer<typeof campaignSchema>, user: AuthUser) {
    const agent = await this.get(key);
    const market = marketFor(input.country);
    const country = market?.name ?? input.country;
    const offerings = await this.prisma.db.offering.findMany({ where: { slug: { in: agent.offeringSlugs }, isActive: true }, select: { id: true } });
    const desk = isInternational(country) ? 'International' : 'India';
    const c = await this.prisma.db.campaign.create({
      data: {
        name: `${agent.name.replace(/ agent$/i, '')}: ${input.cities.join(', ')}`.slice(0, 120),
        description: `${agent.name}, ${desk} desk. ${agent.description}`.slice(0, 2_000),
        status: 'ACTIVE',
        agentId: agent.id,
        industries: [],
        countries: [country],
        cities: input.cities,
        discoverySources: ['GOOGLE_PLACES', 'BRAVE_SEARCH', 'INSTAGRAM'],
        channels: ['EMAIL'],
        dailyResearchLimit: input.dailyResearchLimit,
        dailyOutreachLimit: input.dailyOutreachLimit,
        schedule: { timezone: market?.timezone ?? 'Asia/Kolkata', days: market?.workDays ?? [1, 2, 3, 4, 5, 6], startHour: 9, endHour: 19, runsPerDay: 2 },
        requireApprovalFirstOutreach: true,
        createdById: user.id,
        offerings: { create: offerings.map((o) => ({ offeringId: o.id })) },
      },
    });
    await this.audit.record({ actorUserId: user.id, action: 'campaign.create', entityType: 'Campaign', entityId: c.id, metadata: { salesAgent: key, country, cities: input.cities } });
    return { ...c, note: (market?.code ?? HOME_COUNTRY) !== HOME_COUNTRY && !agent.enabledInternational ? `${agent.name} is switched off for the International desk; switch it on to start.` : null };
  }
}

@Controller('sales-agents')
export class SalesAgentsController {
  constructor(private readonly agents: SalesAgentsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_READ)
  list(@CurrentUser() user: AuthUser) {
    return this.agents.list(user);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  create(@Body(new ZodPipe(createSchema)) body: z.infer<typeof createSchema>, @CurrentUser() user: AuthUser) {
    return this.agents.create(body, user);
  }

  @Get(':key')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_READ)
  get(@Param('key') key: string) {
    return this.agents.get(key);
  }

  @Put(':key')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  update(@Param('key') key: string, @Body(new ZodPipe(updateSchema)) body: z.infer<typeof updateSchema>, @CurrentUser() user: AuthUser) {
    return this.agents.update(key, body, user);
  }

  @Post(':key/campaigns')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  createCampaign(@Param('key') key: string, @Body(new ZodPipe(campaignSchema)) body: z.infer<typeof campaignSchema>, @CurrentUser() user: AuthUser) {
    return this.agents.createCampaign(key, body, user);
  }
}

@Module({ controllers: [SalesAgentsController], providers: [SalesAgentsService] })
export class SalesAgentsModule {}
