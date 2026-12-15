import { BadRequestException, Body, Controller, Get, HttpCode, Injectable, Module, Param, Patch, Post } from '@nestjs/common';
import type { Prisma } from '@appzeto/database';
import { campaignDesks, JOB_PRIORITY, PERMISSIONS, QUEUES } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPatchPipe, ZodPipe } from '../common/zod';
import { QueueService } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';

const SOURCES = ['BRAVE_SEARCH', 'GOOGLE_PLACES', 'WEBSITE', 'DIRECTORY', 'NEWS', 'JOB_LISTING', 'SOCIAL_PUBLIC', 'HUNTER', 'INSTAGRAM', 'CSV_IMPORT', 'MANUAL', 'INBOUND'] as const;
const CHANNELS = ['EMAIL', 'WHATSAPP', 'WEBCHAT', 'LINKEDIN', 'X', 'PHONE', 'MANUAL'] as const;

const scheduleSchema = z.object({
  timezone: z.string().default('Asia/Kolkata').refine((tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Unknown time zone'),
  days: z.array(z.number().int().min(1).max(7)).default([1, 2, 3, 4, 5, 6]),
  startHour: z.number().int().min(0).max(23).default(9),
  endHour: z.number().int().min(1).max(24).default(19),
  runsPerDay: z.number().int().min(1).max(12).default(2),
});

const campaignSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2_000).nullish(),
  offeringIds: z.array(z.string()).default([]),
  agentId: z.string().max(40).nullish(),
  industries: z.array(z.string().max(80)).max(30).default([]),
  countries: z.array(z.string().max(60)).max(20).default([]),
  cities: z.array(z.string().max(60)).max(100).default([]),
  discoverySources: z.array(z.enum(SOURCES)).default(['BRAVE_SEARCH', 'GOOGLE_PLACES']),
  channels: z.array(z.enum(CHANNELS)).default(['EMAIL']),
  dailyResearchLimit: z.number().int().min(0).max(500).default(25),
  dailyOutreachLimit: z.number().int().min(0).max(200).default(10),
  dailyBudgetUsd: z.number().min(0).max(100).default(0.5),
  monthlyBudgetUsd: z.number().min(0).max(1_000).default(10),
  schedule: scheduleSchema.default({ timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5, 6], startHour: 9, endHour: 19, runsPerDay: 2 }),
  qualificationRules: z.record(z.string(), z.unknown()).nullish(),
  followUpStrategy: z.record(z.string(), z.unknown()).nullish(),
  requireApprovalFirstOutreach: z.boolean().default(true),
  requireApprovalFollowUps: z.boolean().default(false),
  startsAt: z.coerce.date().nullish(),
  endsAt: z.coerce.date().nullish(),
});
const updateSchema = campaignSchema.partial();

@Injectable()
export class CampaignsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly audit: AuditLogService,
  ) {}

  async list(user: AuthUser) {
    const all = await this.prisma.db.campaign.findMany({
      orderBy: { createdAt: 'desc' },
      include: { offerings: { select: { offering: { select: { id: true, name: true } } } }, _count: { select: { leads: true } } },
    });
    const campaigns = user.desk ? all.filter((c) => campaignDesks(c.countries).includes(user.desk!)) : all;
    return campaigns.map(({ offerings, ...c }) => ({ ...c, offerings: offerings.map((o) => o.offering) }));
  }

  async get(id: string) {
    const c = await this.prisma.db.campaign.findUniqueOrThrow({
      where: { id },
      include: { offerings: { select: { offering: { select: { id: true, name: true, slug: true } } } }, _count: { select: { leads: true } } },
    });
    const [byStage, recentRuns] = await Promise.all([
      this.prisma.db.lead.groupBy({ by: ['stage'], where: { campaignId: id }, _count: { _all: true } }),
      this.prisma.db.agentRun.findMany({
        where: { campaignId: id, agent: 'DISCOVERY' },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { id: true, status: true, task: true, output: true, error: true, costUsd: true, createdAt: true, finishedAt: true },
      }),
    ]);
    return {
      ...c,
      desks: campaignDesks(c.countries),
      offerings: c.offerings.map((o) => o.offering),
      leadsByStage: Object.fromEntries(byStage.map((s) => [s.stage, s._count._all])),
      recentDiscoveryRuns: recentRuns,
    };
  }

  private async checkOfferings(ids: string[]) {
    if (!ids.length) return;
    const found = await this.prisma.db.offering.count({ where: { id: { in: ids }, isActive: true } });
    if (found !== ids.length) throw new BadRequestException('One or more offerings do not exist or are inactive');
  }

  async create(input: z.infer<typeof campaignSchema>, userId: string) {
    const { offeringIds, ...data } = input;
    await this.checkOfferings(offeringIds);
    const c = await this.prisma.db.campaign.create({
      data: {
        ...data,
        schedule: data.schedule as Prisma.InputJsonValue,
        qualificationRules: (data.qualificationRules ?? undefined) as Prisma.InputJsonValue | undefined,
        followUpStrategy: (data.followUpStrategy ?? undefined) as Prisma.InputJsonValue | undefined,
        createdById: userId,
        offerings: { create: offeringIds.map((offeringId) => ({ offeringId })) },
      },
    });
    await this.audit.record({ actorUserId: userId, action: 'campaign.create', entityType: 'Campaign', entityId: c.id });
    return c;
  }

  async update(id: string, input: z.infer<typeof updateSchema>, userId: string) {
    const { offeringIds, ...data } = input;
    if (offeringIds) await this.checkOfferings(offeringIds);
    const c = await this.prisma.db.$transaction(async (tx) => {
      if (offeringIds) {
        await tx.campaignOffering.deleteMany({ where: { campaignId: id } });
        await tx.campaignOffering.createMany({ data: offeringIds.map((offeringId) => ({ campaignId: id, offeringId })) });
      }
      return tx.campaign.update({
        where: { id },
        data: {
          ...data,
          schedule: data.schedule as Prisma.InputJsonValue | undefined,
          qualificationRules: data.qualificationRules === undefined ? undefined : ((data.qualificationRules ?? undefined) as Prisma.InputJsonValue),
          followUpStrategy: data.followUpStrategy === undefined ? undefined : ((data.followUpStrategy ?? undefined) as Prisma.InputJsonValue),
        },
      });
    });
    await this.audit.record({ actorUserId: userId, action: 'campaign.update', entityType: 'Campaign', entityId: id, metadata: { fields: Object.keys(input) } });
    return c;
  }

  async setStatus(id: string, status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED', userId: string) {
    const current = await this.prisma.db.campaign.findUniqueOrThrow({ where: { id }, include: { _count: { select: { offerings: true } } } });
    if (status === 'ACTIVE' && current._count.offerings === 0) throw new BadRequestException('Add at least one offering before activating');
    const c = await this.prisma.db.campaign.update({ where: { id }, data: { status } });
    await this.audit.record({ actorUserId: userId, action: `campaign.${status.toLowerCase()}`, entityType: 'Campaign', entityId: id });
    return c;
  }

  /** Run discovery now, outside the schedule (still subject to daily limits, quotas and budgets). */
  async runDiscovery(id: string, userId: string) {
    const c = await this.prisma.db.campaign.findUniqueOrThrow({ where: { id } });
    if (c.status !== 'ACTIVE') throw new BadRequestException('Activate the campaign first');
    const job = await this.queues.get(QUEUES.DISCOVERY).add('discover', { campaignId: id }, { jobId: `discovery-${id}-manual-${Date.now()}`, priority: JOB_PRIORITY.DISCOVERY });
    await this.audit.record({ actorUserId: userId, action: 'campaign.run_discovery', entityType: 'Campaign', entityId: id });
    return { queued: true, jobId: job.id };
  }
}

@Controller('campaigns')
export class CampaignsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_READ)
  list(@CurrentUser() user: AuthUser) {
    return this.campaigns.list(user);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_READ)
  get(@Param('id') id: string) {
    return this.campaigns.get(id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  create(@Body(new ZodPipe(campaignSchema)) body: z.infer<typeof campaignSchema>, @CurrentUser() user: AuthUser) {
    return this.campaigns.create(body, user.id);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  update(@Param('id') id: string, @Body(new ZodPatchPipe(updateSchema)) body: z.infer<typeof updateSchema>, @CurrentUser() user: AuthUser) {
    return this.campaigns.update(id, body, user.id);
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  activate(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.campaigns.setStatus(id, 'ACTIVE', user.id);
  }

  @Post(':id/pause')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  pause(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.campaigns.setStatus(id, 'PAUSED', user.id);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  archive(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.campaigns.setStatus(id, 'ARCHIVED', user.id);
  }

  @Post(':id/run-discovery')
  @HttpCode(202)
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  run(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.campaigns.runDiscovery(id, user.id);
  }
}

@Module({ controllers: [CampaignsController], providers: [CampaignsService] })
export class CampaignsModule {}
