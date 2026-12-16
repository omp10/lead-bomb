import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { PrismaClient } from '@appzeto/database';
import { fillCompany } from '@appzeto/shared';
import type { ZodType } from 'zod';
import { BudgetGuard } from './budget';
import { costUsd, UnknownModelPriceError, worstCaseCostUsd } from './pricing';
import { AnthropicProvider } from './providers/anthropic-provider';
import { GeminiProvider } from './providers/gemini-provider';
import { parseModelRef, type ProviderName, RouterProvider } from './providers/router-provider';
import { AiOutputError, strictJsonSchema } from './providers/shared';
import { hashEmbedding, LOCAL_EMBEDDING_MODEL, MockProvider, type MockableRequest } from './providers/mock-provider';
import { OpenAiProvider } from './providers/openai-provider';
import { SettingsReader } from './settings-reader';
import { estimateTokens } from './tokens';
import type { ImageInput, LlmProvider, ModelRoute, StructuredRequest, TokenUsage } from './types';

/** Dimension of KnowledgeChunk.embedding — changing it needs a migration. */
export const EMBEDDING_DIMENSIONS = 1536;
const IMAGE_TOKEN_ESTIMATE = 1_100; // conservative per-image estimate for budgeting
const EMBED_BATCH = 64;
/** Callers size maxOutputTokens for the answer. Claude's thinking counts toward the same limit, so it gets its own room. */
export const THINKING_ROOM = 4_000;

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
    /** When set, every structured request is appended to <dir>/requests.jsonl for the model comparison. */
    private readonly captureDir?: string,
  ) {
    this.budget = new BudgetGuard(prisma, settings);
  }

  get isMock(): boolean {
    return this.provider.isMock;
  }

  async structured<T>(original: StructuredCall<T>): Promise<CallResult<T>> {
    const [routing, pricing, company] = await Promise.all([this.settings.get('ai.modelRouting'), this.settings.get('ai.modelPricing'), this.settings.get('company.profile')]);
    // Only our own instructions are filled in; the input holds third-party text.
    const call = { ...original, instructions: fillCompany(original.instructions, company) };
    const model = routing[call.route];
    const maxOutputTokens = (call.maxOutputTokens ?? 2_000) + (model.startsWith('anthropic:') && !this.provider.isMock ? THINKING_ROOM : 0);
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
    if (this.captureDir) await this.capture(call, model, maxOutputTokens);
    const result = await this.provider.generateStructured(req).catch(async (err: unknown) => {
      if (err instanceof AiOutputError && err.billed) {
        const { model: served, usage } = err.billed;
        await this.recordUsage(`${call.operation} [failed]`, served, usage, callCost(served, model, usage, pricing), call.context);
      }
      throw err;
    });
    const cost = callCost(result.model, model, result.usage, pricing);
    await this.recordUsage(call.operation, result.model, result.usage, cost, call.context);
    return { data: result.data, model: result.model, usage: result.usage, costUsd: cost, isMock: this.provider.isMock };
  }

  /** Embeds texts in batches. Returns vectors in input order plus the model that produced them. */
  async embed(texts: string[], operation: string, context?: UsageContext): Promise<{ vectors: number[][]; model: string }> {
    const [routing, pricing] = await Promise.all([this.settings.get('ai.modelRouting'), this.settings.get('ai.modelPricing')]);
    if (routing.embeddingDimensions !== EMBEDDING_DIMENSIONS) {
      throw new Error(`ai.modelRouting.embeddingDimensions must be ${EMBEDDING_DIMENSIONS} to match the database column`);
    }
    // Built-in hash embeddings: no provider call, no cost, nothing to record.
    if (!this.provider.isMock && routing.embedding === LOCAL_EMBEDDING_MODEL) {
      return { vectors: texts.map((t) => hashEmbedding(t, EMBEDDING_DIMENSIONS)), model: LOCAL_EMBEDDING_MODEL };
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

  /** Records the request (not the answer) for offline replay against other models. */
  private async capture<T>(call: StructuredCall<T>, model: string, maxOutputTokens: number) {
    try {
      await mkdir(this.captureDir!, { recursive: true });
      const line = {
        at: new Date().toISOString(),
        operation: call.operation,
        route: call.route,
        model,
        instructions: call.instructions,
        input: call.input,
        images: call.images ?? [],
        schemaName: call.schemaName,
        jsonSchema: strictJsonSchema(call.schema, call.schemaName),
        maxOutputTokens,
        temperature: call.temperature,
      };
      await appendFile(path.join(this.captureDir!, 'requests.jsonl'), `${JSON.stringify(line)}\n`);
    } catch {
      // Capturing is a diagnostic aid; it must never break the real call.
    }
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
          provider: USAGE_PROVIDER[parseModelRef(model).provider],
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

const USAGE_PROVIDER: Record<ProviderName, 'OPENAI' | 'ANTHROPIC' | 'GEMINI'> = { openai: 'OPENAI', anthropic: 'ANTHROPIC', gemini: 'GEMINI' };

/**
 * Cost of a call. A server-side fallback can answer with a different model than requested;
 * if that model has no configured price, charge the requested model's price rather than
 * failing after the call already happened.
 */
function callCost(served: string, requested: string, usage: TokenUsage, pricing: Parameters<typeof costUsd>[2]): number {
  try {
    return costUsd(served, usage, pricing);
  } catch (err) {
    if (err instanceof UnknownModelPriceError && served !== requested) return costUsd(requested, usage, pricing);
    throw err;
  }
}

export interface AiRuntimeEnv {
  AI_MODE: 'mock' | 'live';
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  GEMINI_API_KEY?: string;
  AI_CAPTURE_DIR?: string;
}

/** The real providers that have keys, behind one router. Used by the app and the model comparison. */
export function createLiveProvider(env: AiRuntimeEnv): RouterProvider {
  return new RouterProvider({
    ...(env.OPENAI_API_KEY ? { openai: new OpenAiProvider(env.OPENAI_API_KEY) } : {}),
    ...(env.ANTHROPIC_API_KEY ? { anthropic: new AnthropicProvider(env.ANTHROPIC_API_KEY) } : {}),
    ...(env.GEMINI_API_KEY ? { gemini: new GeminiProvider(env.GEMINI_API_KEY) } : {}),
  });
}

export function createAiService(prisma: PrismaClient, env: AiRuntimeEnv): AiService {
  const live = env.AI_MODE === 'live' ? createLiveProvider(env) : null;
  const provider: LlmProvider = live && live.configured.length ? live : new MockProvider();
  return new AiService(prisma, provider, new SettingsReader(prisma), env.AI_CAPTURE_DIR || undefined);
}
