import { DelayedError, type Job } from 'bullmq';
import type { AgentType, Prisma, PrismaClient } from '@appzeto/database';
import type { Logger } from 'pino';
import { type AgentControl, AgentStoppedError } from './agent-control';

const STOPPED_RETRY_MS = 60_000;

/** Thrown by job work that must wait (send window, daily cap, lock held). The job is rescheduled, not failed. */
export class DeferError extends Error {
  constructor(
    readonly until: Date,
    reason: string,
  ) {
    super(reason);
    this.name = 'DeferError';
  }
}

export interface AgentJobContext {
  agentRunId: string;
}

/**
 * Wraps an agent job: checks the emergency stop / pause, records an AgentRun (visible in
 * the control centre with tokens and cost), and on stop *defers* the job instead of
 * failing it, so nothing is lost while agents are paused.
 */
export async function runAgentJob<T>(
  deps: { prisma: PrismaClient; control: AgentControl; log: Logger },
  job: Job,
  token: string | undefined,
  meta: { agent: AgentType; task: string; leadId?: string; campaignId?: string; input?: Prisma.InputJsonValue },
  work: (ctx: AgentJobContext) => Promise<T>,
): Promise<T> {
  try {
    await deps.control.assertMayRun(meta.agent);
  } catch (err) {
    if (err instanceof AgentStoppedError && token) {
      await job.moveToDelayed(Date.now() + STOPPED_RETRY_MS, token);
      throw new DelayedError();
    }
    throw err;
  }

  const run = await deps.prisma.agentRun.create({
    data: {
      agent: meta.agent,
      status: 'RUNNING',
      queue: job.queueName,
      jobId: job.id,
      task: meta.task,
      leadId: meta.leadId,
      campaignId: meta.campaignId,
      input: meta.input,
      attempt: job.attemptsMade + 1,
      startedAt: new Date(),
    },
  });

  try {
    const output = await work({ agentRunId: run.id });
    await deps.prisma.agentRun.update({
      where: { id: run.id },
      data: { status: 'SUCCEEDED', finishedAt: new Date(), output: JSON.parse(JSON.stringify(output ?? null)) },
    });
    return output;
  } catch (err) {
    if (err instanceof DeferError && token) {
      await deps.prisma.agentRun.update({ where: { id: run.id }, data: { status: 'SKIPPED', finishedAt: new Date(), output: { deferredUntil: err.until.toISOString(), reason: err.message } } });
      await job.moveToDelayed(Math.max(err.until.getTime(), Date.now() + 1_000), token);
      throw new DelayedError();
    }
    const message = err instanceof Error ? err.message : String(err);
    await deps.prisma.agentRun.update({ where: { id: run.id }, data: { status: 'FAILED', finishedAt: new Date(), error: message.slice(0, 2_000) } });
    deps.log.warn({ agent: meta.agent, jobId: job.id, err: message }, 'agent job failed');
    throw err;
  }
}

/** True when BullMQ will not retry this job again. */
export const isFinalAttempt = (job: Job) => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
