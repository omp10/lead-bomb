import { Controller, Get, Injectable, Module, type MessageEvent, Query, Sse } from '@nestjs/common';
import { deskWhere, type Prisma } from '@appzeto/database';
import { type Permission, PERMISSIONS } from '@appzeto/shared';
import { defer, filter, from, interval, map, merge, type Observable, scan, startWith, switchMap, takeUntil, timer } from 'rxjs';
import { z } from 'zod';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { onDesk, viaDesk, viaDeskOrNone } from '../common/desk';
import { deskNotificationIds } from '../common/desk-notifications';
import { ZodPipe } from '../common/zod';
import { PrismaService } from '../infra/prisma.service';
import { SettingsModule } from '../settings/settings.module';
import { SettingsService } from '../settings/settings.service';

const DAY = 86_400_000;
const IST = 'Asia/Kolkata';
const dayKey = (d: Date, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

const overviewQuery = z.object({
  tz: z.string().max(60).default(IST).refine((v) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: v });
      return true;
    } catch {
      return false;
    }
  }, 'Unknown time zone'),
});

const runsQuery = z.object({
  status: z.enum(['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'SKIPPED']).optional(),
  agent: z.string().max(40).optional(),
  leadId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Topics the dashboard refreshes when they change. */
const TOPICS = ['notifications', 'approvals', 'conversations', 'meetings', 'leads', 'agents'] as const;
type Topic = (typeof TOPICS)[number];
type Snapshot = Record<Topic, string> & { unread: number; approvals_pending: number | null; emergencyStop: boolean | null };

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  private can(user: AuthUser, p: Permission) {
    return user.permissions.includes(p);
  }
  private leadScope(user: AuthUser): Prisma.LeadWhereInput {
    return { ...(this.can(user, PERMISSIONS.LEADS_READ_ALL) ? {} : { assignedToId: user.id }), ...onDesk(user.desk) };
  }
  private viaLead(user: AuthUser) {
    return { ...(this.can(user, PERMISSIONS.LEADS_READ_ALL) ? {} : { lead: { assignedToId: user.id } }), ...viaDesk(user.desk) };
  }
  private approvalScope(user: AuthUser): Prisma.ApprovalWhereInput {
    return { ...(this.can(user, PERMISSIONS.LEADS_READ_ALL) ? {} : { OR: [{ leadId: null }, { lead: { is: { assignedToId: user.id } } }] }), ...viaDeskOrNone(user.desk) };
  }

  async overview(user: AuthUser, tz: string) {
    const db = this.prisma.db;
    const since = new Date(Date.now() - 7 * DAY);
    const leadWhere = this.leadScope(user);
    const [byStage, byTemp, hot, meetings, openConvs, newLeads, sent, approvals, failedRuns, control] = await Promise.all([
      db.lead.groupBy({ by: ['stage'], where: leadWhere, _count: { _all: true } }),
      db.lead.groupBy({ by: ['temperature'], where: { ...leadWhere, stage: { notIn: ['LOST', 'DISQUALIFIED', 'CONVERTED'] } }, _count: { _all: true } }),
      db.lead.findMany({
        where: { ...leadWhere, temperature: 'HOT', stage: { notIn: ['LOST', 'DISQUALIFIED', 'CONVERTED'] } },
        orderBy: [{ totalScore: 'desc' }, { updatedAt: 'desc' }],
        take: 6,
        select: { id: true, stage: true, totalScore: true, lastContactedAt: true, company: { select: { name: true, city: true } } },
      }),
      db.meeting.findMany({
        where: { ...this.viaLead(user), status: { in: ['CONFIRMED', 'RESCHEDULED'] }, endsAt: { gte: new Date() } },
        orderBy: { startsAt: 'asc' },
        take: 6,
        select: { id: true, title: true, startsAt: true, endsAt: true, meetLink: true, status: true, lead: { select: { id: true, company: { select: { name: true } } } } },
      }),
      db.conversation.findMany({
        where: { ...this.viaLead(user), status: { not: 'CLOSED' }, lastInboundAt: { not: null } },
        select: { id: true, mode: true, lastInboundAt: true, lastMessageAt: true },
        take: 500,
        orderBy: { lastMessageAt: 'desc' },
      }),
      db.lead.findMany({ where: { ...leadWhere, discoveredAt: { gte: since } }, select: { discoveredAt: true } }),
      db.message.findMany({ where: { conversation: this.viaLead(user), direction: 'OUTBOUND', sentAt: { gte: since } }, select: { sentAt: true } }),
      this.can(user, PERMISSIONS.APPROVALS_DECIDE)
        ? db.approval.count({ where: { status: 'PENDING', ...this.approvalScope(user) } })
        : Promise.resolve(null),
      this.can(user, PERMISSIONS.AGENTS_READ) ? db.agentRun.count({ where: { status: 'FAILED', createdAt: { gte: new Date(Date.now() - DAY) } } }) : Promise.resolve(null),
      this.settings.get('agents.control'),
    ]);

    const days: { day: string; leads: number; sent: number }[] = [];
    for (let i = 6; i >= 0; i--) days.push({ day: dayKey(new Date(Date.now() - i * DAY), tz), leads: 0, sent: 0 });
    const bump = (d: Date | null, k: 'leads' | 'sent') => {
      const row = d && days.find((x) => x.day === dayKey(d, tz));
      if (row) row[k]++;
    };
    newLeads.forEach((l) => bump(l.discoveredAt, 'leads'));
    sent.forEach((m) => bump(m.sentAt, 'sent'));

    return {
      stages: Object.fromEntries(byStage.map((s) => [s.stage, s._count._all])),
      temperatures: Object.fromEntries(byTemp.map((t) => [t.temperature, t._count._all])),
      hotLeads: hot,
      upcomingMeetings: meetings,
      inbox: {
        awaitingReply: openConvs.filter((c) => c.lastInboundAt && c.lastMessageAt && c.lastInboundAt.getTime() >= c.lastMessageAt.getTime()).length,
        humanMode: openConvs.filter((c) => c.mode === 'HUMAN').length,
      },
      pendingApprovals: approvals,
      failedRuns24h: failedRuns,
      emergencyStop: control.emergencyStop,
      last7Days: days,
    };
  }

  runs(q: z.infer<typeof runsQuery>, user: AuthUser) {
    return this.prisma.db.agentRun.findMany({
      where: { ...(q.status ? { status: q.status } : {}), ...(q.agent ? { agent: q.agent as never } : {}), ...(q.leadId ? { leadId: q.leadId } : {}), ...(user.desk ? { AND: [{ OR: [{ leadId: null }, { lead: { is: deskWhere(user.desk) } }] }] } : {}) },
      orderBy: { createdAt: 'desc' },
      take: q.limit,
      select: {
        id: true, agent: true, status: true, task: true, error: true, costUsd: true, attempt: true, startedAt: true, finishedAt: true, createdAt: true, output: true,
        lead: { select: { id: true, company: { select: { name: true } } } },
      },
    });
  }

  /** Cheap per-user fingerprints: when one changes, the dashboard refetches that topic. */
  async snapshot(user: AuthUser): Promise<Snapshot> {
    const db = this.prisma.db;
    const t = (d: Date | null | undefined, n: number | null = null) => `${d?.getTime() ?? 0}:${n ?? ''}`;
    const canApprove = this.can(user, PERMISSIONS.APPROVALS_DECIDE);
    const canAgents = this.can(user, PERMISSIONS.AGENTS_READ);
    const [notif, unread, appr, conv, msg, meet, lead, runs, activeRuns, control] = await Promise.all([
      db.notification.aggregate({ where: { userId: user.id }, _max: { createdAt: true } }),
      user.desk ? deskNotificationIds(db, user.id, user.desk, { unread: true, limit: 100 }).then((ids) => ids.length) : db.notification.count({ where: { userId: user.id, readAt: null } }),
      canApprove ? db.approval.groupBy({ by: ['status'], where: { status: 'PENDING', ...this.approvalScope(user) }, _count: { _all: true }, _max: { createdAt: true } }) : Promise.resolve([]),
      db.conversation.aggregate({ where: this.viaLead(user), _max: { updatedAt: true } }),
      db.message.aggregate({ where: { conversation: this.viaLead(user) }, _max: { createdAt: true }, _count: { _all: true } }),
      db.meeting.aggregate({ where: this.viaLead(user), _max: { updatedAt: true } }),
      db.lead.aggregate({ where: this.leadScope(user), _max: { updatedAt: true } }),
      canAgents ? db.agentRun.aggregate({ _max: { createdAt: true } }) : Promise.resolve(null),
      canAgents ? db.agentRun.count({ where: { status: { in: ['QUEUED', 'RUNNING'] } } }) : Promise.resolve(null),
      this.settings.get('agents.control'),
    ]);
    const pending = appr[0]?._count._all ?? 0;
    return {
      notifications: t(notif._max.createdAt, unread),
      approvals: canApprove ? t(appr[0]?._max.createdAt, pending) : '',
      conversations: `${t(conv._max.updatedAt)}|${t(msg._max.createdAt, msg._count._all)}`,
      meetings: t(meet._max.updatedAt),
      leads: t(lead._max.updatedAt),
      agents: `${t(runs?._max.createdAt, activeRuns)}|${control.emergencyStop}`,
      unread,
      approvals_pending: canApprove ? pending : null,
      emergencyStop: control.emergencyStop,
    };
  }
}

@Controller()
export class DashboardController {
  constructor(private readonly service: DashboardService) {}

  @Get('overview')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  overview(@Query(new ZodPipe(overviewQuery)) q: z.infer<typeof overviewQuery>, @CurrentUser() user: AuthUser) {
    return this.service.overview(user, q.tz);
  }

  @Get('agents/runs')
  @RequirePermissions(PERMISSIONS.AGENTS_READ)
  runs(@Query(new ZodPipe(runsQuery)) q: z.infer<typeof runsQuery>, @CurrentUser() user: AuthUser) {
    return this.service.runs(q, user);
  }

  /**
   * Server-sent events for the dashboard: `{ changed: Topic[], unread, approvals, emergencyStop }` whenever
   * something the user can see changes, plus a ping every 25 s. The stream ends after 10 minutes and the
   * browser reconnects, which also re-checks the session.
   */
  @Sse('events')
  events(@CurrentUser() user: AuthUser): Observable<MessageEvent> {
    const changes = interval(4_000).pipe(
      startWith(0),
      switchMap(() => defer(() => from(this.service.snapshot(user)))),
      scan<Snapshot, { prev: Snapshot | null; cur: Snapshot | null }>((acc, cur) => ({ prev: acc.cur, cur }), { prev: null, cur: null }),
      map(({ prev, cur }) => ({ changed: TOPICS.filter((k) => prev && prev[k] !== cur![k]), first: !prev, cur: cur! })),
      filter((x) => x.first || x.changed.length > 0),
      map((x) => ({ data: { changed: x.changed, unread: x.cur.unread, approvals: x.cur.approvals_pending, emergencyStop: x.cur.emergencyStop } }) as MessageEvent),
    );
    const ping = interval(25_000).pipe(map(() => ({ type: 'ping', data: {} }) as MessageEvent));
    return merge(changes, ping).pipe(takeUntil(timer(10 * 60_000)));
  }
}

@Module({ imports: [SettingsModule], controllers: [DashboardController], providers: [DashboardService] })
export class DashboardModule {}
