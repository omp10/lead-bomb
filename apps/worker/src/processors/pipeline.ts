import { type Job, type Processor, type Queue, UnrecoverableError } from 'bullmq';
import { type AiService, BudgetExceededError } from '@appzeto/ai';
import { agentEnabledFor, type PrismaClient } from '@appzeto/database';
import type { DiscoveryProvider, InstagramClient } from '@appzeto/integrations';
import { isInternational, JOB_PRIORITY, marketSwitchFor, parseSetting, SETTINGS } from '@appzeto/shared';
import type { Logger } from 'pino';
import { runDiscovery } from '../agents/discovery';
import { researchCompany } from '../agents/research';
import { dropCompetitor } from '../agents/competitor';
import { auditCompany } from '../audit/run-audit';
import { qualifyLead } from '../agents/qualify';
import type { SearchGate } from '../agents/search-gate';
import type { BrowserPool } from '../browser/pool';
import type { AgentControl } from '../runtime/agent-control';
import { runAgentJob } from '../runtime/agent-job';

interface Deps {
  prisma: PrismaClient;
  ai: AiService;
  control: AgentControl;
  log: Logger;
  gate: SearchGate;
  pool: BrowserPool;
  providers: DiscoveryProvider[];
  instagram?: InstagramClient | null;
  researchQueue: Queue;
  auditQueue: Queue;
  qualificationQueue: Queue;
  /** When set, newly qualified leads in active email campaigns get a first-outreach draft. */
  outreachQueue?: Queue;
  storageDir: string;
}

/** One pending qualification per lead: repeated requests while one is queued collapse into it. */
export async function enqueueQualification(queue: Queue, leadId: string, reason: string) {
  await queue.add('qualify', { leadId, reason }, { deduplication: { id: `qualify-${leadId}` }, priority: JOB_PRIORITY.QUALIFICATION });
}

/** Budget exhaustion will not fix itself within the retry window: stop retrying. */
function unrecoverableOnBudget(err: unknown): never {
  if (err instanceof BudgetExceededError) throw new UnrecoverableError(err.message);
  throw err;
}

export function createDiscoveryProcessor(deps: Deps): Processor {
  return async (job: Job<{ campaignId: string }>, token?: string) => {
    const campaign = await deps.prisma.campaign.findUnique({ where: { id: job.data.campaignId }, select: { name: true } });
    if (!campaign) return { skipped: 'campaign deleted' };
    return runAgentJob(
      deps,
      job,
      token,
      { agent: 'DISCOVERY', task: `Finding prospects for "${campaign.name}"`, campaignId: job.data.campaignId },
      (ctx) =>
        runDiscovery(
          {
            ...deps,
            enqueueResearch: async (r) => {
              await deps.researchQueue.add('research', r, { jobId: `research-${r.leadId}`, priority: JOB_PRIORITY.RESEARCH });
            },
          },
          job.data.campaignId,
          ctx.agentRunId,
        ),
    ).catch(unrecoverableOnBudget);
  };
}

export function createResearchProcessor(deps: Deps): Processor {
  return async (job: Job<{ companyId: string; leadId?: string; campaignId?: string; force?: boolean }>, token?: string) => {
    const company = await deps.prisma.company.findUnique({ where: { id: job.data.companyId }, select: { name: true, website: true } });
    if (!company) return { skipped: 'company deleted' };
    return runAgentJob(
      deps,
      job,
      token,
      {
        agent: 'RESEARCH',
        task: `Researching ${company.name}${company.website ? ` (${new URL(company.website).hostname})` : ''}`,
        leadId: job.data.leadId,
        campaignId: job.data.campaignId,
        input: job.data,
      },
      async (ctx) => {
        const result = await researchCompany(deps, job.data, ctx.agentRunId);
        // A competitor stops here: no audit, no scoring, no outreach.
        const competitor = job.data.leadId ? await dropCompetitor(deps, job.data.leadId) : null;
        if (competitor) return { ...result, dropped: competitor };
        // Research done (or reused): audit next, which then qualifies. Without a website, qualify now.
        const [auditCfg, qCfg] = await Promise.all([deps.ai.settings.get('audit.config'), deps.ai.settings.get('qualification.config')]);
        if (auditCfg.autoAuditAfterResearch && company.website) {
          await deps.auditQueue.add(
            'audit',
            { companyId: job.data.companyId, leadId: job.data.leadId, campaignId: job.data.campaignId },
            // Audits are cached per company, so one job per lead per day is cheap.
            { jobId: `audit-${job.data.companyId}-${job.data.leadId ?? 'none'}-${new Date().toISOString().slice(0, 10)}`, priority: JOB_PRIORITY.AUDIT },
          );
        } else if (qCfg.autoQualify && job.data.leadId) {
          await enqueueQualification(deps.qualificationQueue, job.data.leadId, 'research finished');
        }
        return result;
      },
    ).catch(unrecoverableOnBudget);
  };
}

export function createAuditProcessor(deps: Deps): Processor {
  return async (job: Job<{ companyId: string; leadId?: string; campaignId?: string; force?: boolean }>, token?: string) => {
    const company = await deps.prisma.company.findUnique({ where: { id: job.data.companyId }, select: { name: true } });
    if (!company) return { skipped: 'company deleted' };
    return runAgentJob(
      deps,
      job,
      token,
      { agent: 'AUDIT', task: `Auditing ${company.name}'s website`, leadId: job.data.leadId, campaignId: job.data.campaignId, input: job.data },
      async (ctx) => {
        const result = await auditCompany(deps, job.data, ctx.agentRunId);
        // Audited, reused or skipped (robots.txt): qualification can use whatever evidence exists.
        if (job.data.leadId && (await deps.ai.settings.get('qualification.config')).autoQualify) {
          await enqueueQualification(deps.qualificationQueue, job.data.leadId, 'audit finished');
        }
        return result;
      },
    ).catch(unrecoverableOnBudget);
  };
}

export function createQualificationProcessor(deps: Deps): Processor {
  return async (job: Job<{ leadId: string; reason?: string }>, token?: string) => {
    const lead = await deps.prisma.lead.findUnique({ where: { id: job.data.leadId }, select: { campaignId: true, company: { select: { name: true } } } });
    if (!lead) return { skipped: 'lead deleted' };
    return runAgentJob(
      deps,
      job,
      token,
      { agent: 'QUALIFICATION', task: `Qualifying ${lead.company.name}`, leadId: job.data.leadId, campaignId: lead.campaignId ?? undefined, input: job.data },
      async (ctx) => {
        const result = await qualifyLead(deps, job.data.leadId, ctx.agentRunId);
        if (deps.outreachQueue) await maybeQueueFirstOutreach(deps.prisma, deps.outreachQueue, job.data.leadId);
        return result;
      },
    ).catch(unrecoverableOnBudget);
  };
}

/** Qualified lead + active campaign using email + no conversation yet → draft the first email (approval still applies). */
export async function maybeQueueFirstOutreach(prisma: PrismaClient, outreachQueue: Queue, leadId: string) {
  const lead = await prisma.lead.findUnique({
    where: { id: leadId },
    select: { stage: true, aiPaused: true, campaign: { select: { status: true, channels: true } }, _count: { select: { conversations: true } } },
  });
  if (!lead || lead.stage !== 'QUALIFIED' || lead.aiPaused || lead._count.conversations > 0) return false;
  if (lead.campaign?.status !== 'ACTIVE' || !lead.campaign.channels.includes('EMAIL')) return false;
  await outreachQueue.add('draft-first', { leadId }, { jobId: `first-${leadId}`, priority: JOB_PRIORITY.OUTREACH });
  return true;
}

interface Schedule {
  timezone?: string;
  days?: number[];
  startHour?: number;
  endHour?: number;
  runsPerDay?: number;
}

/** Local hour and ISO weekday (1 = Monday) in a time zone. */
function localTime(timezone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: 'numeric', weekday: 'short', hourCycle: 'h23' }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
  return { hour, weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(wd) + 1 };
}

export function isWithinSchedule(schedule: Schedule, now = new Date()): boolean {
  const { hour, weekday } = localTime(schedule.timezone ?? 'Asia/Kolkata', now);
  const days = schedule.days?.length ? schedule.days : [1, 2, 3, 4, 5, 6];
  return days.includes(weekday) && hour >= (schedule.startHour ?? 9) && hour < (schedule.endHour ?? 19);
}

/**
 * Runs every 15 minutes: for each ACTIVE campaign inside its schedule window, enqueue a
 * discovery run if it has done fewer than `runsPerDay` today and none in the last
 * (window / runsPerDay) hours. Job ids make double-enqueueing impossible.
 */
export async function campaignTick(prisma: PrismaClient, discoveryQueue: Queue, log: Logger) {
  const campaigns = await prisma.campaign.findMany({ where: { status: 'ACTIVE' }, select: { id: true, schedule: true, endsAt: true, startsAt: true, countries: true, agent: { select: { enabledIndia: true, enabledInternational: true } } } });
  // Campaigns whose country is switched off in Settings → Markets do not run (and use no run slots).
  const stored = await prisma.systemSetting.findUnique({ where: { key: 'markets.config' } });
  let markets = SETTINGS['markets.config'].default as { markets: Record<string, { enabled: boolean; dailyNewLeads: number; dailyFirstEmails: number }> };
  try {
    if (stored) markets = parseSetting('markets.config', stored.value);
  } catch (err) {
    log.warn({ err: String(err) }, 'invalid markets.config, using defaults');
  }
  const now = new Date();
  let enqueued = 0;
  for (const c of campaigns) {
    if ((c.startsAt && c.startsAt > now) || (c.endsAt && c.endsAt < now)) continue;
    if (!marketSwitchFor(markets, c.countries[0]).enabled) continue;
    if (!agentEnabledFor(c.agent, isInternational(c.countries[0]))) continue;
    const schedule = (c.schedule ?? {}) as Schedule;
    if (!isWithinSchedule(schedule, now)) continue;
    const runsPerDay = Math.max(1, schedule.runsPerDay ?? 2);
    const windowHours = Math.max(1, (schedule.endHour ?? 19) - (schedule.startHour ?? 9));
    const gapMs = (windowHours / runsPerDay) * 3_600_000;
    const startOfDay = new Date(new Date().setUTCHours(0, 0, 0, 0));
    const runs = await prisma.agentRun.findMany({
      where: { agent: 'DISCOVERY', campaignId: c.id, createdAt: { gte: startOfDay } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (runs.length >= runsPerDay) continue;
    if (runs[0] && now.getTime() - runs[0].createdAt.getTime() < gapMs) continue;
    const slot = `${now.toISOString().slice(0, 10)}-${runs.length}`;
    await discoveryQueue.add('discover', { campaignId: c.id }, { jobId: `discovery-${c.id}-${slot}`, priority: JOB_PRIORITY.DISCOVERY });
    enqueued++;
  }
  if (enqueued) log.info({ enqueued }, 'campaign tick enqueued discovery runs');
  return { campaigns: campaigns.length, enqueued };
}
