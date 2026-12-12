import type { AgentType, Prisma, PrismaClient } from '@appzeto/database';
import { z, type ZodType } from 'zod';

/**
 * Every capability an agent has is a registered tool: a name, a Zod input schema, the
 * agents allowed to use it, and a handler that goes through normal backend services.
 * The model never gets shell, SQL or raw HTTP access — only these functions.
 */
export interface ToolContext {
  agent: AgentType;
  agentRunId: string;
  leadId?: string;
  campaignId?: string;
}

export interface ToolDefinition<I = unknown, O = unknown> {
  name: string;
  description: string;
  input: ZodType<I>;
  allowedAgents: AgentType[];
  /** Tools that change state or contact someone. Logged with extra care; may require approval. */
  sideEffect: boolean;
  handler: (input: I, ctx: ToolContext) => Promise<O>;
}

export type ToolOutcome =
  | { ok: true; output: unknown }
  | { ok: false; error: string };

export class ToolLimitExceededError extends Error {
  constructor(max: number) {
    super(`Tool call limit (${max}) reached for this run`);
    this.name = 'ToolLimitExceededError';
  }
}

export const defineTool = <I, O>(def: ToolDefinition<I, O>) => def as ToolDefinition<unknown, unknown>;

const MAX_LOGGED_OUTPUT = 8_000;

function truncateForLog(value: unknown): Prisma.InputJsonValue {
  const json = JSON.stringify(value ?? null);
  if (json.length <= MAX_LOGGED_OUTPUT) return JSON.parse(json);
  return { truncated: true, preview: json.slice(0, MAX_LOGGED_OUTPUT) };
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly maxToolCallsPerRun: () => Promise<number>,
  ) {}

  register(tool: ToolDefinition): this {
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(tool.name)) throw new Error(`Invalid tool name: ${tool.name}`);
    if (this.tools.has(tool.name)) throw new Error(`Tool already registered: ${tool.name}`);
    this.tools.set(tool.name, tool);
    return this;
  }

  forAgent(agent: AgentType): ToolDefinition[] {
    return [...this.tools.values()].filter((t) => t.allowedAgents.includes(agent));
  }

  /** Function-tool definitions for the OpenAI Responses API, limited to what this agent may use. */
  openAiTools(agent: AgentType) {
    return this.forAgent(agent).map((t) => ({
      type: 'function' as const,
      name: t.name,
      description: t.description,
      parameters: z.toJSONSchema(t.input, { target: 'draft-7' }) as Record<string, unknown>,
      strict: false,
    }));
  }

  /**
   * Executes a tool call requested by a model. Never throws for bad model input: the error
   * is returned so the model can correct itself. Throws only when the run must stop.
   */
  async execute(ctx: ToolContext, name: string, rawArgs: unknown): Promise<ToolOutcome> {
    const max = await this.maxToolCallsPerRun();
    const used = await this.prisma.toolCall.count({ where: { agentRunId: ctx.agentRunId } });
    if (used >= max) throw new ToolLimitExceededError(max);

    const started = Date.now();
    const tool = this.tools.get(name);
    let outcome: ToolOutcome;

    if (!tool) {
      outcome = { ok: false, error: `Unknown tool "${name}"` };
    } else if (!tool.allowedAgents.includes(ctx.agent)) {
      outcome = { ok: false, error: `Tool "${name}" is not available to the ${ctx.agent} agent` };
    } else {
      const args = typeof rawArgs === 'string' ? safeJson(rawArgs) : rawArgs;
      const parsed = tool.input.safeParse(args);
      if (!parsed.success) {
        outcome = { ok: false, error: `Invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}` };
      } else {
        try {
          outcome = { ok: true, output: await tool.handler(parsed.data, ctx) };
        } catch (err) {
          outcome = { ok: false, error: err instanceof Error ? err.message : 'Tool failed' };
        }
      }
    }

    await this.prisma.toolCall.create({
      data: {
        agentRunId: ctx.agentRunId,
        toolName: name.slice(0, 64),
        input: truncateForLog(rawArgs),
        output: outcome.ok ? truncateForLog(outcome.output) : undefined,
        status: outcome.ok ? 'SUCCEEDED' : 'FAILED',
        error: outcome.ok ? undefined : outcome.error,
        durationMs: Date.now() - started,
      },
    });
    return outcome;
  }
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}
