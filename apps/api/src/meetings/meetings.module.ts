import { Body, ConflictException, Controller, Get, HttpCode, Injectable, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import type { Prisma } from '@appzeto/database';
import { deskFor, JOB_PRIORITY, PERMISSIONS, QUEUES } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { viaDesk } from '../common/desk';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPipe } from '../common/zod';
import { QueueService } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';

const ACTIVE = ['CONFIRMED', 'RESCHEDULED'] as const;
const listQuery = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  status: z.enum(['PROPOSED', 'CONFIRMED', 'RESCHEDULED', 'CANCELLED', 'COMPLETED', 'NO_SHOW']).optional(),
  leadId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const cancelSchema = z.object({ reason: z.string().trim().min(3).max(500), notifyProspect: z.boolean().default(true) });
const outcomeSchema = z.object({ status: z.enum(['COMPLETED', 'NO_SHOW']), note: z.string().max(2_000).optional() });

@Injectable()
export class MeetingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly audit: AuditLogService,
  ) {}

  private scope(user: AuthUser): Prisma.MeetingWhereInput {
    return user.permissions.includes(PERMISSIONS.LEADS_READ_ALL) ? {} : { OR: [{ organizerId: user.id }, { lead: { assignedToId: user.id } }] };
  }

  private async visible(id: string, user: AuthUser) {
    const m = await this.prisma.db.meeting.findFirst({ where: { id, ...this.scope(user) } });
    if (!m) throw new NotFoundException('Meeting not found');
    return m;
  }

  list(q: z.infer<typeof listQuery>, user: AuthUser) {
    return this.prisma.db.meeting.findMany({
      where: {
        ...this.scope(user),
        ...viaDesk(user.desk),
        ...(q.status ? { status: q.status } : {}),
        ...(q.leadId ? { leadId: q.leadId } : {}),
        ...(q.from || q.to ? { startsAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lt: q.to } : {}) } } : {}),
      },
      orderBy: { startsAt: 'asc' },
      take: q.limit,
      include: { lead: { select: { id: true, stage: true, temperature: true, company: { select: { name: true } } } }, contact: { select: { fullName: true, email: true } }, organizer: { select: { id: true, name: true } } },
    });
  }

  async get(id: string, user: AuthUser) {
    await this.visible(id, user);
    const m = await this.prisma.db.meeting.findUniqueOrThrow({
      where: { id },
      include: { lead: { select: { id: true, stage: true, temperature: true, totalScore: true, company: { select: { name: true, website: true, country: true } } } }, contact: true, organizer: { select: { id: true, name: true, email: true } } },
    });
    return { ...m, desks: [deskFor(m.lead.company.country)] };
  }

  async propose(conversationId: string, user: AuthUser) {
    const conv = await this.prisma.db.conversation.findFirst({
      where: { id: conversationId, ...(user.permissions.includes(PERMISSIONS.LEADS_READ_ALL) ? {} : { lead: { assignedToId: user.id } }) },
      select: { id: true, status: true, mode: true },
    });
    if (!conv) throw new NotFoundException('Conversation not found');
    if (conv.status === 'CLOSED' || conv.mode === 'PAUSED') throw new ConflictException('Conversation is closed or paused');
    await this.queues.get(QUEUES.MEETING).add('propose', { conversationId, requestedById: user.id }, { jobId: `propose-${conversationId}-${Date.now()}`, priority: JOB_PRIORITY.MEETING });
    await this.audit.record({ actorUserId: user.id, action: 'meeting.propose_requested', entityType: 'Conversation', entityId: conversationId });
    return { queued: true, note: 'Free slots are checked against the calendar and sent to the prospect; booking happens when they pick one.' };
  }

  async cancel(id: string, input: z.infer<typeof cancelSchema>, user: AuthUser) {
    const m = await this.visible(id, user);
    if (!(ACTIVE as readonly string[]).includes(m.status) && m.status !== 'PROPOSED') throw new ConflictException(`Meeting is ${m.status}`);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.meeting.update({ where: { id }, data: { status: 'CANCELLED', cancelledReason: input.reason } });
      await tx.approval.updateMany({ where: { type: 'MEETING', status: 'PENDING', payload: { path: ['meetingId'], equals: id } }, data: { status: 'CANCELLED', decidedAt: new Date(), decisionNote: 'Meeting cancelled' } });
      const lead = await tx.lead.findUnique({ where: { id: m.leadId }, select: { stage: true } });
      if (lead?.stage === 'MEETING_BOOKED') await tx.lead.update({ where: { id: m.leadId }, data: { stage: 'ENGAGED', nextActionAt: null } });
    });
    if (m.status !== 'PROPOSED') {
      await this.queues.get(QUEUES.MEETING).add('cancel', { meetingId: id, notifyProspect: input.notifyProspect }, { jobId: `cancel-${id}`, priority: JOB_PRIORITY.MEETING });
    }
    await this.audit.record({ actorUserId: user.id, action: 'meeting.cancel', entityType: 'Meeting', entityId: id, metadata: { reason: input.reason, notifyProspect: input.notifyProspect } });
    return { cancelled: true };
  }

  async outcome(id: string, input: z.infer<typeof outcomeSchema>, user: AuthUser) {
    const m = await this.visible(id, user);
    if (!(ACTIVE as readonly string[]).includes(m.status)) throw new ConflictException(`Meeting is ${m.status}`);
    if (m.startsAt > new Date()) throw new ConflictException('The meeting has not started yet');
    await this.prisma.db.meeting.update({ where: { id }, data: { status: input.status } });
    if (input.note) await this.prisma.db.note.create({ data: { leadId: m.leadId, authorId: user.id, body: `Meeting ${input.status === 'COMPLETED' ? 'notes' : '(no-show)'}: ${input.note}` } });
    await this.prisma.db.lead.update({ where: { id: m.leadId }, data: { nextActionAt: null } });
    await this.audit.record({ actorUserId: user.id, action: 'meeting.outcome', entityType: 'Meeting', entityId: id, metadata: { status: input.status } });
    return { status: input.status };
  }

  async briefing(id: string, user: AuthUser) {
    await this.visible(id, user);
    await this.queues.get(QUEUES.MEETING).add('briefing', { meetingId: id }, { jobId: `briefing-${id}-${Date.now()}`, priority: JOB_PRIORITY.MEETING });
    return { queued: true };
  }
}

@Controller()
export class MeetingsController {
  constructor(private readonly service: MeetingsService) {}

  @Get('meetings')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  list(@Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>, @CurrentUser() user: AuthUser) {
    return this.service.list(q, user);
  }

  @Get('meetings/:id')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  get(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.get(id, user);
  }

  @Post('conversations/:id/propose-meeting')
  @HttpCode(202)
  @RequirePermissions(PERMISSIONS.MEETINGS_MANAGE)
  propose(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.propose(id, user);
  }

  @Post('meetings/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.MEETINGS_MANAGE)
  cancel(@Param('id') id: string, @Body(new ZodPipe(cancelSchema)) body: z.infer<typeof cancelSchema>, @CurrentUser() user: AuthUser) {
    return this.service.cancel(id, body, user);
  }

  @Post('meetings/:id/outcome')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.MEETINGS_MANAGE)
  outcome(@Param('id') id: string, @Body(new ZodPipe(outcomeSchema)) body: z.infer<typeof outcomeSchema>, @CurrentUser() user: AuthUser) {
    return this.service.outcome(id, body, user);
  }

  @Post('meetings/:id/briefing')
  @HttpCode(202)
  @RequirePermissions(PERMISSIONS.MEETINGS_MANAGE)
  briefing(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.briefing(id, user);
  }
}

@Module({ controllers: [MeetingsController], providers: [MeetingsService] })
export class MeetingsModule {}
