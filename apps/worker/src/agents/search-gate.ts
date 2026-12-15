import type { AiService } from '@appzeto/ai';
import type { PrismaClient, UsageProvider } from '@appzeto/database';
import type { DiscoveryProvider, DiscoveryQuery, DiscoveryResult } from '@appzeto/integrations';
import { periodStarts } from '@appzeto/ai';

export class QuotaExceededError extends Error {
  constructor(provider: string, quota: number) {
    super(`${provider} monthly quota of ${quota} calls reached (settings → discovery.quotas)`);
    this.name = 'QuotaExceededError';
  }
}

/**
 * Every paid search goes through here: monthly quota check, budget check, the call, and a
 * UsageLog row with its estimated cost. Mock providers are logged at zero cost.
 */
export class SearchGate {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly ai: AiService,
  ) {}

  private async quotaFor(provider: UsageProvider) {
    const q = await this.ai.settings.get('discovery.quotas');
    if (provider === 'BRAVE_SEARCH') return { quota: q.braveMonthlyQueries, usdPerCall: q.braveUsdPer1000 / 1000, free: 0 };
    if (provider === 'GOOGLE_PLACES') return { quota: q.placesMonthlyCalls, usdPerCall: q.placesUsdPer1000 / 1000, free: q.placesFreeMonthlyCalls };
    if (provider === 'HUNTER') return { quota: q.hunterMonthlySearches, usdPerCall: q.hunterUsdPer1000 / 1000, free: 0 };
    throw new Error(`No quota configured for ${provider}`);
  }

  async usedThisMonth(provider: UsageProvider): Promise<number> {
    const agg = await this.prisma.usageLog.aggregate({
      where: { provider, createdAt: { gte: periodStarts().month }, NOT: { operation: { endsWith: '[mock]' } } },
      _sum: { quantity: true },
    });
    return agg._sum.quantity ?? 0;
  }

  async run<T>(
    provider: UsageProvider,
    isMock: boolean,
    operation: string,
    ctx: { agentRunId?: string; campaignId?: string; leadId?: string },
    call: () => Promise<T>,
  ): Promise<T> {
    const { quota, usdPerCall, free } = await this.quotaFor(provider);
    let cost = 0;
    if (!isMock) {
      const used = await this.usedThisMonth(provider);
      if (used >= quota) throw new QuotaExceededError(provider, quota);
      cost = used < free ? 0 : usdPerCall;
      await this.ai.budget.assertCanSpend(cost, ctx.campaignId);
    }
    const result = await call();
    await this.prisma.usageLog.create({
      data: {
        provider,
        operation: isMock ? `${operation} [mock]` : operation,
        quantity: 1,
        estimatedCostUsd: cost,
        agentRunId: ctx.agentRunId,
        campaignId: ctx.campaignId,
        leadId: ctx.leadId,
      },
    });
    return result;
  }

  search(provider: DiscoveryProvider, query: DiscoveryQuery, ctx: { agentRunId?: string; campaignId?: string }): Promise<DiscoveryResult[]> {
    const usageProvider: UsageProvider = provider.id === 'GOOGLE_PLACES' ? 'GOOGLE_PLACES' : 'BRAVE_SEARCH';
    return this.run(usageProvider, provider.isMock, `discovery.${query.kind}`, ctx, () => provider.search(query));
  }
}
