import { type Job, type Processor, UnrecoverableError } from 'bullmq';
import { type AiService, BudgetExceededError, ingestDocument, MockNotConfiguredError } from '@appzeto/ai';
import type { PrismaClient } from '@appzeto/database';
import { UnsafeUrlError } from '@appzeto/shared';
import type { Logger } from 'pino';
import type { AgentControl } from '../runtime/agent-control';
import { isFinalAttempt, runAgentJob } from '../runtime/agent-job';

interface Deps {
  prisma: PrismaClient;
  ai: AiService;
  control: AgentControl;
  log: Logger;
}

/** Chunks and embeds knowledge documents. */
export function createDocumentProcessor(deps: Deps): Processor {
  return async (job: Job<{ documentId: string; force?: boolean }>, token?: string) => {
    const { documentId, force = false } = job.data;
    const doc = await deps.prisma.knowledgeDocument.findUnique({ where: { id: documentId }, select: { title: true } });
    if (!doc) return { skipped: 'document deleted' };

    try {
      return await runAgentJob(deps, job, token, { agent: 'KNOWLEDGE', task: `Indexing "${doc.title.slice(0, 80)}"`, input: { documentId } }, async (ctx) => {
        const result = await ingestDocument(deps.prisma, deps.ai, documentId, { agentRunId: ctx.agentRunId }, { force });
        deps.log.info({ documentId, ...result }, 'document indexed');
        return result;
      });
    } catch (err) {
      // Errors that retrying cannot fix fail immediately instead of burning retries.
      const permanent = err instanceof UnsafeUrlError || err instanceof MockNotConfiguredError || (err instanceof Error && /no text content|HTTP 4\d\d/.test(err.message));
      if (permanent || isFinalAttempt(job) || err instanceof BudgetExceededError) {
        await deps.prisma.knowledgeDocument.update({
          where: { id: documentId },
          data: { status: 'FAILED', error: err instanceof Error ? err.message.slice(0, 1_000) : 'Unknown error' },
        }).catch(() => undefined);
      }
      if (permanent) throw new UnrecoverableError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  };
}
