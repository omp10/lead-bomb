import { Controller, Get, Inject, Injectable, Module, Query } from '@nestjs/common';
import { type AiService, periodStarts } from '@appzeto/ai';
import { type ApiEnv, PERMISSIONS } from '@appzeto/shared';
import { z } from 'zod';
import { RequirePermissions } from '../common/auth.decorators';
import { ZodPipe } from '../common/zod';
import { ENV } from '../config/env.module';
import { AI_SERVICE, QueueService } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';

const logsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  provider: z.enum(['OPENAI', 'BRAVE_SEARCH', 'GOOGLE_PLACES', 'HUNTER', 'GMAIL', 'GOOGLE_CALENDAR', 'WHATSAPP']).optional(),
});

@Injectable()
export class UsageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    @Inject(AI_SERVICE) private readonly ai: AiService,
    @Inject(ENV) private readonly env: ApiEnv,
  ) {}

  async summary() {
    const budget = await this.ai.budget.summary();
    const { month } = periodStarts();
    const grouped = await this.prisma.db.usageLog.groupBy({
      by: ['provider', 'model'],
      where: { createdAt: { gte: month } },
      _sum: { estimatedCostUsd: true, actualCostUsd: true, inputTokens: true, cachedTokens: true, outputTokens: true, quantity: true },
      _count: { _all: true },
    });
    const rate = this.env.USD_INR_RATE;
    return {
      aiMode: this.ai.isMock ? 'mock' : 'live',
      currency: { usdInrRate: rate },
      today: { spentUsd: budget.dailySpentUsd, limitUsd: budget.dailyLimitUsd, spentInr: budget.dailySpentUsd * rate },
      month: { spentUsd: budget.monthlySpentUsd, limitUsd: budget.monthlyLimitUsd, spentInr: budget.monthlySpentUsd * rate },
      alertAt: budget.alertAt,
      byModelThisMonth: grouped.map((g) => ({
        provider: g.provider,
        model: g.model,
        calls: g._count._all,
        inputTokens: g._sum.inputTokens ?? 0,
        cachedTokens: g._sum.cachedTokens ?? 0,
        outputTokens: g._sum.outputTokens ?? 0,
        estimatedCostUsd: Number(g._sum.estimatedCostUsd ?? 0),
        actualCostUsd: g._sum.actualCostUsd === null ? null : Number(g._sum.actualCostUsd),
      })),
    };
  }

  logs(q: z.infer<typeof logsQuery>) {
    return this.prisma.db.usageLog.findMany({ where: { provider: q.provider }, orderBy: { createdAt: 'desc' }, take: q.limit });
  }

  queuesStatus() {
    return this.queues.counts();
  }
}

@Controller()
export class UsageController {
  constructor(private readonly usage: UsageService) {}

  @Get('usage/summary')
  @RequirePermissions(PERMISSIONS.USAGE_READ)
  summary() {
    return this.usage.summary();
  }

  @Get('usage/logs')
  @RequirePermissions(PERMISSIONS.USAGE_READ)
  logs(@Query(new ZodPipe(logsQuery)) q: z.infer<typeof logsQuery>) {
    return this.usage.logs(q);
  }

  @Get('agents/queues')
  @RequirePermissions(PERMISSIONS.AGENTS_READ)
  queues() {
    return this.usage.queuesStatus();
  }
}

@Module({ controllers: [UsageController], providers: [UsageService] })
export class UsageModule {}
