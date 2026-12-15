import { Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import type { AiService } from '@appzeto/ai';
import { applyLeadScore, type Prisma } from '@appzeto/database';
import { JOB_PRIORITY, PERMISSIONS, QUEUES, SCORE_DIMENSIONS, type ScoreDimension, SIGNAL_LEVELS, type StoredSignals } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { deskNotificationIds } from '../common/desk-notifications';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPipe } from '../common/zod';
import { AI_SERVICE, QueueService } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';

const overrideSchema = z.object({ level: z.enum(SIGNAL_LEVELS), note: z.string().min(3).max(1_000) });
const notificationsQuery = z.object({ unread: z.enum(['true', 'false']).optional(), limit: z.coerce.number().int().min(1).max(100).default(30) });

@Injectable()
export class ScoringService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly audit: AuditLogService,
    @Inject(AI_SERVICE) private readonly ai: AiService,
  ) {}

  private async visibleLead(leadId: string, user: AuthUser) {
    const scope = user.permissions.includes(PERMISSIONS.LEADS_READ_ALL) ? {} : { assignedToId: user.id };
    const lead = await this.prisma.db.lead.findFirst({ where: { id: leadId, ...scope }, select: { id: true, stage: true } });
    if (!lead) throw new NotFoundException('Lead not found');
    return lead;
  }

  private async rules() {
    const [config, q] = await Promise.all([this.ai.settings.get('scoring.config'), this.ai.settings.get('qualification.config')]);
    return { config, rules: { minTemperature: q.minTemperature, minFitScore: q.minFitScore, notifyOn: q.notifyOn } };
  }

  async getScore(leadId: string, user: AuthUser) {
    await this.visibleLead(leadId, user);
    const [score, matches, history] = await Promise.all([
      this.prisma.db.leadScore.findUnique({ where: { leadId } }),
      this.prisma.db.leadOfferingMatch.findMany({ where: { leadId }, include: { offering: { select: { id: true, name: true, slug: true } } }, orderBy: { fitScore: 'desc' } }),
      this.prisma.db.leadScoreHistory.findMany({
        where: { leadId },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: { id: true, previousTotal: true, newTotal: true, previousTemperature: true, newTemperature: true, reason: true, createdAt: true, changedBy: { select: { id: true, name: true } }, agentRunId: true },
      }),
    ]);
    const { config } = await this.rules();
    return { score, matches, history, currentConfigWeights: config.weights };
  }

  async requalify(leadId: string, user: AuthUser) {
    await this.visibleLead(leadId, user);
    await this.queues.get(QUEUES.QUALIFICATION).add('qualify', { leadId, reason: 'requested by user' }, { deduplication: { id: `qualify-${leadId}` }, priority: JOB_PRIORITY.QUALIFICATION });
    await this.audit.record({ actorUserId: user.id, action: 'lead.requalify', entityType: 'Lead', entityId: leadId });
    return { queued: true };
  }

  /** A person sets (or clears) one dimension. Recomputed immediately, no AI involved. */
  async setOverride(leadId: string, dimension: ScoreDimension, input: z.infer<typeof overrideSchema> | null, user: AuthUser) {
    await this.visibleLead(leadId, user);
    const { config, rules } = await this.rules();
    const me = await this.prisma.db.user.findUniqueOrThrow({ where: { id: user.id }, select: { name: true } });
    const result = await this.prisma.db.$transaction(async (tx) => {
      const current = await tx.leadScore.findUnique({ where: { leadId }, select: { signals: true } });
      const overrides = { ...((current?.signals as StoredSignals | null)?.overrides ?? {}) };
      if (input) overrides[dimension] = { level: input.level, note: input.note, byUserId: user.id, byName: me.name, at: new Date().toISOString() };
      else delete overrides[dimension];
      return applyLeadScore(tx, {
        leadId,
        overrides,
        reason: input ? `${me.name} set ${dimension} to ${input.level}: ${input.note}` : `${me.name} removed the ${dimension} override`,
        changedById: user.id,
        config,
        rules,
      });
    });
    await this.audit.record({
      actorUserId: user.id,
      action: input ? 'lead.score_override' : 'lead.score_override_removed',
      entityType: 'Lead',
      entityId: leadId,
      metadata: { dimension, ...(input ?? {}), total: result.score.total, temperature: result.score.temperature } as Prisma.InputJsonValue,
    });
    return { total: result.score.total, temperature: result.score.temperature, stage: result.stage, explanation: result.score.explanation };
  }

  /** Recompute every stored score with the current config (after a weights change). No AI calls. */
  async rescoreAll(user: AuthUser) {
    const { config, rules } = await this.rules();
    const ids = (await this.prisma.db.leadScore.findMany({ select: { leadId: true } })).map((s) => s.leadId);
    let changed = 0;
    for (const leadId of ids) {
      const r = await this.prisma.db.$transaction((tx) => applyLeadScore(tx, { leadId, reason: 'Rescored with updated scoring settings', config, rules }));
      if (r.previousTotal !== r.score.total || r.previousTemperature !== r.score.temperature) changed++;
    }
    await this.audit.record({ actorUserId: user.id, action: 'scoring.rescore_all', metadata: { leads: ids.length, changed } });
    return { leads: ids.length, changed };
  }

  async notifications(user: AuthUser, q: z.infer<typeof notificationsQuery>) {
    const ids = user.desk ? await deskNotificationIds(this.prisma.db, user.id, user.desk, { unread: q.unread === 'true', limit: q.limit }) : null;
    return this.prisma.db.notification.findMany({
      where: { userId: user.id, ...(q.unread === 'true' ? { readAt: null } : {}), ...(ids ? { id: { in: ids } } : {}) },
      orderBy: { createdAt: 'desc' },
      take: q.limit,
    });
  }

  async markRead(user: AuthUser, id?: string) {
    // "Mark all read" clears only the side of the panel the person is looking at.
    const ids = !id && user.desk ? await deskNotificationIds(this.prisma.db, user.id, user.desk, { unread: true, limit: 10_000 }) : null;
    const r = await this.prisma.db.notification.updateMany({ where: { userId: user.id, readAt: null, ...(id ? { id } : {}), ...(ids ? { id: { in: ids } } : {}) }, data: { readAt: new Date() } });
    return { updated: r.count };
  }
}

@Controller()
export class ScoringController {
  constructor(private readonly scoring: ScoringService) {}

  @Get('leads/:id/score')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  score(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.scoring.getScore(id, user);
  }

  @Post('leads/:id/qualify')
  @HttpCode(202)
  @RequirePermissions(PERMISSIONS.LEADS_WRITE)
  qualify(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.scoring.requalify(id, user);
  }

  @Put('leads/:id/signals/:dimension')
  @RequirePermissions(PERMISSIONS.LEADS_WRITE)
  override(
    @Param('id') id: string,
    @Param('dimension', new ZodPipe(z.enum(SCORE_DIMENSIONS))) dimension: ScoreDimension,
    @Body(new ZodPipe(overrideSchema)) body: z.infer<typeof overrideSchema>,
    @CurrentUser() user: AuthUser,
  ) {
    return this.scoring.setOverride(id, dimension, body, user);
  }

  @Delete('leads/:id/signals/:dimension')
  @RequirePermissions(PERMISSIONS.LEADS_WRITE)
  clear(@Param('id') id: string, @Param('dimension', new ZodPipe(z.enum(SCORE_DIMENSIONS))) dimension: ScoreDimension, @CurrentUser() user: AuthUser) {
    return this.scoring.setOverride(id, dimension, null, user);
  }

  @Post('scoring/rescore-all')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  rescore(@CurrentUser() user: AuthUser) {
    return this.scoring.rescoreAll(user);
  }

  @Get('notifications')
  notifications(@Query(new ZodPipe(notificationsQuery)) q: z.infer<typeof notificationsQuery>, @CurrentUser() user: AuthUser) {
    return this.scoring.notifications(user, q);
  }

  @Post('notifications/read-all')
  @HttpCode(200)
  readAll(@CurrentUser() user: AuthUser) {
    return this.scoring.markRead(user);
  }

  @Post('notifications/:id/read')
  @HttpCode(200)
  read(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.scoring.markRead(user, id);
  }
}

@Module({ controllers: [ScoringController], providers: [ScoringService] })
export class ScoringModule {}
