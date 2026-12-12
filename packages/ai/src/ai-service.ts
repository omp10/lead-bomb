import type { PrismaClient } from '@appzeto/database';
import type { ZodType } from 'zod';
import { BudgetGuard } from './budget';
import { costUsd, worstCaseCostUsd } from './pricing';
import { MockProvider, type MockableRequest } from './providers/mock-provider';
import { OpenAiProvider } from './providers/openai-provider';
import { SettingsReader } from './settings-reader';
import { estimateTokens } from './tokens';
import type { ImageInput, LlmProvider, ModelRoute, StructuredRequest, TokenUsage } from './types';

/** Dimension of KnowledgeChunk.embedding — changing it needs a migration. */
export const EMBEDDING_DIMENSIONS = 1536;
const IMAGE_TOKEN_ESTIMATE = 1_100; // conservative per-image estimate for budgeting
const EMBED_BATCH = 64;

export class RunLimitExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RunLimitExceededError';
  }
}

/** Links a call's cost to whatever caused it, for the cost dashboard. */
export interface UsageContext {
  agentRunId?: string;
  campaignId?: string;
  leadId?: string;
}

export interface StructuredCall<T> {
  route: ModelRoute;
  /** Short label for cost reports, e.g. "knowledge.answer", "research.profile". */
  operation: string;
  instructions: string;
  input: string;
  images?: ImageInput[];
  schema: ZodType<T>;
  schemaName: string;
  maxOutputTokens?: number;
  temperature?: number;
  context?: UsageContext;
  /** Output used in AI_MODE=mock. Must be visibly labelled as mock data. */
  mock?: (req: StructuredRequest<T>) => T;
}

export interface CallResult<T> {
  data: T;
  model: string;
  usage: TokenUsage;
  costUsd: number;
  isMock: boolean;
}

/**
 * The single entry point for every model call in the platform. It picks the model for the
 * route, enforces budgets and per-run token caps, calls the provider, and records usage and
 * cost against the agent run, lead and campaign.
 */
export class AiService {
  readonly budget: BudgetGuard;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly provider: LlmProvider,
    readonly settings: SettingsReader,
  ) {
    this.budget = new BudgetGuard(prisma, settings);
  }

  get isMock(): boolean {
    return this.provider.isMock;
  }

  async structured<T>(call: StructuredCall<T>): Promise<CallResult<T>> {
    const [routing, pricing] = await Promise.all([this.settings.get('ai.modelRouting'), this.settings.get('ai.modelPricing')]);
    const model = routing[call.route];
    const maxOutputTokens = call.maxOutputTokens ?? 2_000;
    const estimatedInput = estimateTokens(call.instructions + call.input) + (call.images?.length ?? 0) * IMAGE_TOKEN_ESTIMATE;

    await this.assertRunTokenBudget(call.context?.agentRunId, estimatedInput + maxOutputTokens);
    if (!this.provider.isMock) {
      await this.budget.assertCanSpend(worstCaseCostUsd(model, estimatedInput, maxOutputTokens, pricing), call.context?.campaignId);
    }

    const req: MockableRequest<T> = {
      model,
      instructions: call.instructions,
      input: call.input,
      images: call.images,
      schema: call.schema,
      schemaName: call.schemaName,
      maxOutputTokens,
      temperature: call.temperature,
      mock: call.mock,
    };
    const result = await this.provider.generateStructured(req);
    const cost = costUsd(result.model, result.usage, pricing);
    await this.recordUsage(call.operation, result.model, result.usage, cost, call.context);
    return { data: result.data, model: result.model, usage: result.usage, costUsd: cost, isMock: this.provider.isMock };
  }

  /** Embeds texts in batches. Returns vectors in input order plus the model that produced them. */
  async embed(texts: string[], operation: string, context?: UsageContext): Promise<{ vectors: number[][]; model: string }> {
    const [routing, pricing] = await Promise.all([this.settings.get('ai.modelRouting'), this.settings.get('ai.modelPricing')]);
    if (routing.embeddingDimensions !== EMBEDDING_DIMENSIONS) {
      throw new Error(`ai.modelRouting.embeddingDimensions must be ${EMBEDDING_DIMENSIONS} to match the database column`);
    }
    const vectors: number[][] = [];
    let model = routing.embedding;
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const batch = texts.slice(i, i + EMBED_BATCH);
      if (!this.provider.isMock) {
        const est = batch.reduce((s, t) => s + estimateTokens(t), 0);
        await this.budget.assertCanSpend(worstCaseCostUsd(routing.embedding, est, 0, pricing), context?.campaignId);
      }
      const res = await this.provider.embed(batch, routing.embedding, EMBEDDING_DIMENSIONS);
      model = res.model;
      vectors.push(...res.vectors);
      await this.recordUsage(operation, res.model, res.usage, costUsd(res.model, res.usage, pricing), context);
    }
    return { vectors, model };
  }

  private async assertRunTokenBudget(agentRunId: string | undefined, upcoming: number) {
    if (!agentRunId) return;
    const [limits, run] = await Promise.all([
      this.settings.get('agents.limits'),
      this.prisma.agentRun.findUnique({ where: { id: agentRunId }, select: { inputTokens: true, outputTokens: true } }),
    ]);
    const used = (run?.inputTokens ?? 0) + (run?.outputTokens ?? 0);
    if (used + upcoming > limits.maxTokensPerRun) {
      throw new RunLimitExceededError(`Agent run would exceed ${limits.maxTokensPerRun} tokens (used ${used})`);
    }
  }

  private async recordUsage(operation: string, model: string, usage: TokenUsage, cost: number, ctx?: UsageContext) {
    await this.prisma.$transaction([
      this.prisma.usageLog.create({
        data: {
          provider: 'OPENAI',
          operation: this.provider.isMock ? `${operation} [mock]` : operation,
          model,
          inputTokens: usage.inputTokens,
          cachedTokens: usage.cachedInputTokens,
          outputTokens: usage.outputTokens,
          estimatedCostUsd: cost,
          agentRunId: ctx?.agentRunId,
          campaignId: ctx?.campaignId,
          leadId: ctx?.leadId,
        },
      }),
      ...(ctx?.agentRunId
        ? [
            this.prisma.agentRun.update({
              where: { id: ctx.agentRunId },
              data: {
                inputTokens: { increment: usage.inputTokens },
                outputTokens: { increment: usage.outputTokens },
                costUsd: { increment: cost },
              },
            }),
          ]
        : []),
    ]);
    if (cost > 0) await this.budget.checkAlerts();
  }
}

export interface AiRuntimeEnv {
  AI_MODE: 'mock' | 'live';
  OPENAI_API_KEY?: string;
}

export function createAiService(prisma: PrismaClient, env: AiRuntimeEnv): AiService {
  const provider: LlmProvider =
    env.AI_MODE === 'live' && env.OPENAI_API_KEY ? new OpenAiProvider(env.OPENAI_API_KEY) : new MockProvider();
  return new AiService(prisma, provider, new SettingsReader(prisma));
}
