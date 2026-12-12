import { Prisma, type PrismaClient } from '@appzeto/database';
import { PERMISSIONS } from '@appzeto/shared';
import type { SettingsReader } from './settings-reader';

export class BudgetExceededError extends Error {
  constructor(
    message: string,
    readonly scope: 'global-daily' | 'global-monthly' | 'campaign-daily' | 'campaign-monthly',
  ) {
    super(message);
    this.name = 'BudgetExceededError';
  }
}

export interface SpendSummary {
  dailySpentUsd: number;
  monthlySpentUsd: number;
  dailyLimitUsd: number;
  monthlyLimitUsd: number;
  alertAt: number;
}

/** Periods are calendar days/months in UTC (a day resets at 05:30 IST). */
export function periodStarts(now = new Date()) {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return { day, month };
}

/**
 * Hard spending limits. Every paid call asks `assertCanSpend` with its worst-case cost
 * first; when a limit would be crossed the call is refused, which suspends all paid AI
 * work until the period resets or an admin raises the limit. Concurrent calls can
 * overshoot by at most one worst-case call each, which is why estimates are pessimistic.
 */
export class BudgetGuard {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly settings: SettingsReader,
  ) {}

  private async spentSince(since: Date, campaignId?: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ total: Prisma.Decimal | null }[]>`
      SELECT SUM(COALESCE("actualCostUsd", "estimatedCostUsd")) AS total
      FROM "UsageLog"
      WHERE "createdAt" >= ${since}
      ${campaignId ? Prisma.sql`AND "campaignId" = ${campaignId}` : Prisma.empty}`;
    return Number(rows[0]?.total ?? 0);
  }

  async summary(): Promise<SpendSummary> {
    const cfg = await this.settings.get('budget.global');
    const { day, month } = periodStarts();
    const [dailySpentUsd, monthlySpentUsd] = await Promise.all([this.spentSince(day), this.spentSince(month)]);
    return { dailySpentUsd, monthlySpentUsd, dailyLimitUsd: cfg.dailyLimitUsd, monthlyLimitUsd: cfg.monthlyLimitUsd, alertAt: cfg.alertAt };
  }

  async assertCanSpend(estimatedUsd: number, campaignId?: string): Promise<void> {
    if (estimatedUsd <= 0) return;
    const s = await this.summary();
    if (s.dailySpentUsd + estimatedUsd > s.dailyLimitUsd) {
      throw new BudgetExceededError(`Daily AI budget reached ($${s.dailySpentUsd.toFixed(4)} of $${s.dailyLimitUsd})`, 'global-daily');
    }
    if (s.monthlySpentUsd + estimatedUsd > s.monthlyLimitUsd) {
      throw new BudgetExceededError(`Monthly AI budget reached ($${s.monthlySpentUsd.toFixed(4)} of $${s.monthlyLimitUsd})`, 'global-monthly');
    }
    if (campaignId) {
      const campaign = await this.prisma.campaign.findUnique({
        where: { id: campaignId },
        select: { dailyBudgetUsd: true, monthlyBudgetUsd: true, name: true },
      });
      if (campaign) {
        const { day, month } = periodStarts();
        const [d, m] = await Promise.all([this.spentSince(day, campaignId), this.spentSince(month, campaignId)]);
        if (d + estimatedUsd > Number(campaign.dailyBudgetUsd)) {
          throw new BudgetExceededError(`Campaign "${campaign.name}" daily budget reached`, 'campaign-daily');
        }
        if (m + estimatedUsd > Number(campaign.monthlyBudgetUsd)) {
          throw new BudgetExceededError(`Campaign "${campaign.name}" monthly budget reached`, 'campaign-monthly');
        }
      }
    }
  }

  /** After spending: raise one alert per period at the alert threshold and at 100%. */
  async checkAlerts(): Promise<void> {
    const s = await this.summary();
    const today = new Date().toISOString().slice(0, 10);
    const thisMonth = today.slice(0, 7);
    const checks: [number, number, string, string][] = [
      [s.dailySpentUsd, s.dailyLimitUsd, `budget.daily.${today}`, 'Daily AI budget'],
      [s.monthlySpentUsd, s.monthlyLimitUsd, `budget.monthly.${thisMonth}`, 'Monthly AI budget'],
    ];
    for (const [spent, limit, key, label] of checks) {
      if (limit <= 0) continue;
      const ratio = spent / limit;
      if (ratio >= 1) await this.notifyOnce(`${key}.exceeded`, `${label} reached`, `$${spent.toFixed(2)} of $${limit} spent. Paid AI work is suspended until the period resets or the limit is raised.`);
      else if (ratio >= s.alertAt) await this.notifyOnce(`${key}.alert`, `${label} at ${Math.round(ratio * 100)}%`, `$${spent.toFixed(2)} of $${limit} spent.`);
    }
  }

  private async notifyOnce(type: string, title: string, body: string) {
    if (await this.prisma.notification.findFirst({ where: { type }, select: { id: true } })) return;
    const users = await this.prisma.user.findMany({
      where: { isActive: true, role: { permissions: { some: { permission: { key: PERMISSIONS.USAGE_READ } } } } },
      select: { id: true },
    });
    if (!users.length) return;
    await this.prisma.notification.createMany({
      data: users.map((u) => ({ userId: u.id, type, title, body, link: '/usage' })),
    });
    await this.prisma.auditLog.create({ data: { actorType: 'SYSTEM', action: type, metadata: { title, body } } });
  }
}
