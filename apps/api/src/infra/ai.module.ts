import { Global, Inject, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { type AiService, createAiService } from '@appzeto/ai';
import { type ApiEnv, DEFAULT_JOB_OPTIONS, type QueueName, QUEUES } from '@appzeto/shared';
import { ENV } from '../config/env.module';
import { PrismaService } from './prisma.service';

export const AI_SERVICE = Symbol('AI_SERVICE');

/** Producer side of the job queues. The API only enqueues; the worker processes. */
@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly queues = new Map<QueueName, Queue>();

  constructor(@Inject(ENV) private readonly env: ApiEnv) {}

  get(name: QueueName): Queue {
    let q = this.queues.get(name);
    if (!q) {
      q = new Queue(name, { connection: { url: this.env.REDIS_URL }, defaultJobOptions: DEFAULT_JOB_OPTIONS });
      this.queues.set(name, q);
    }
    return q;
  }

  async counts() {
    const out: Record<string, Record<string, number>> = {};
    for (const name of Object.values(QUEUES)) {
      out[name] = await this.get(name).getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
    }
    return out;
  }

  async onModuleDestroy() {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }
}

@Global()
@Module({
  providers: [
    QueueService,
    {
      provide: AI_SERVICE,
      inject: [PrismaService, ENV],
      useFactory: (prisma: PrismaService, env: ApiEnv): AiService => createAiService(prisma.db, env),
    },
  ],
  exports: [QueueService, AI_SERVICE],
})
export class AiInfraModule {}
