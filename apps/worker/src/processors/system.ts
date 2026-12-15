import type { Job, Processor, Queue } from 'bullmq';
import type { PrismaClient } from '@appzeto/database';
import type { Logger } from 'pino';
import type { BrowserPool } from '../browser/pool';
import type { AgentControl } from '../runtime/agent-control';
import type { AiService } from '@appzeto/ai';
import { reviewOpeners } from '../learning/learning';
import { checkBackups, reviewTests } from '../learning/ab-tests';
import type { ChannelProvider } from '../messaging/channels';
import { handOnTick, morningReports } from '../team/alerts';
import { cleanEvents, deliverEvents } from '../team/events';
import { campaignTick } from './pipeline';

interface Deps {
  prisma: PrismaClient;
  log: Logger;
  control: AgentControl;
  pool: BrowserPool;
  discoveryQueue: Queue;
  ai: AiService;
  channels: ChannelProvider;
  env: { API_PUBLIC_URL: string; ENCRYPTION_KEY: string };
}

/**
 * System jobs. `heartbeat` records that the worker is alive (it runs even during an
 * emergency stop on purpose). `campaign-tick` schedules discovery for active campaigns.
 */
export function createSystemProcessor({ prisma, log, control, pool, discoveryQueue, ai, channels, env }: Deps): Processor {
  return async (job: Job) => {
    switch (job.name) {
      case 'heartbeat': {
        const state = await control.current();
        const value = { at: new Date().toISOString(), emergencyStop: state.emergencyStop, pid: process.pid, browser: pool.stats };
        await prisma.systemSetting.upsert({ where: { key: 'worker.heartbeat' }, update: { value }, create: { key: 'worker.heartbeat', value } });
        log.debug(value, 'heartbeat');
        return { ok: true };
      }
      // People and reports, not agents: these keep running during an emergency stop.
      case 'team-tick':
        return { handOn: await handOnTick({ prisma, ai, log, channels, env }), events: await deliverEvents({ prisma, ai, log, encryptionKey: env.ENCRYPTION_KEY }) };
      case 'morning-report':
        return morningReports({ prisma, ai, log, channels, env });
      case 'campaign-tick': {
        const state = await control.current();
        if (state.emergencyStop || state.pausedAgents.includes('DISCOVERY')) return { skipped: 'discovery stopped' };
        return campaignTick(prisma, discoveryQueue, log);
      }
      case 'opener-review':
        return { openers: await reviewOpeners({ prisma, ai, log }), tests: await reviewTests({ prisma, log }) };
      case 'backup-check':
        await cleanEvents(prisma);
        return checkBackups(prisma);
      default:
        throw new Error(`Unknown system job: ${job.name}`);
    }
  };
}
