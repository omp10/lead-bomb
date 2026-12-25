import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { Queue, Worker, type Processor } from 'bullmq';
import { Redis } from 'ioredis';
import pino from 'pino';
import { createAiService } from '@appzeto/ai';
import { createPrismaClient, ensureSalesAgents } from '@appzeto/database';
import { BraveSearchProvider, type DiscoveryProvider, GooglePlacesProvider, MockDiscoveryProvider, InstagramClient, InstagramProvider } from '@appzeto/integrations';
import { DEFAULT_JOB_OPTIONS, JOB_PRIORITY, loadEnv, QUEUE_CONCURRENCY, QUEUES, type QueueName, workerEnvSchema } from '@appzeto/shared';
import { SearchGate } from './agents/search-gate';
import { BrowserPool } from './browser/pool';
import { ChannelProvider } from './messaging/channels';
import { createDocumentProcessor } from './processors/document';
import { createConversationProcessor, createFollowUpProcessor, createMeetingProcessor, createOutreachProcessor } from './processors/messaging';
import { createAuditProcessor, createDiscoveryProcessor, createQualificationProcessor, createResearchProcessor } from './processors/pipeline';
import { createSystemProcessor } from './processors/system';
import { AgentControl } from './runtime/agent-control';

// Local development reads the root .env; in Docker the environment is provided directly.
const repoRoot = path.resolve(__dirname, '../../..');
loadDotenv({ path: path.join(repoRoot, '.env'), quiet: true });
const env = loadEnv(workerEnvSchema);

const log = pino({
  level: env.LOG_LEVEL,
  transport: env.NODE_ENV === 'development' ? { target: 'pino-pretty', options: { singleLine: true } } : undefined,
});

/** Real providers when keys exist; the labelled mock only when DISCOVERY_MOCK=true. Never a silent fallback. */
function discoveryProviders(): DiscoveryProvider[] {
  if (env.DISCOVERY_MOCK) {
    return [new MockDiscoveryProvider('BRAVE_SEARCH', ['web', 'news']), new MockDiscoveryProvider('GOOGLE_PLACES', ['places'])];
  }
  const providers: DiscoveryProvider[] = [];
  if (env.BRAVE_SEARCH_API_KEY) providers.push(new BraveSearchProvider(env.BRAVE_SEARCH_API_KEY));
  if (env.GOOGLE_PLACES_API_KEY) providers.push(new GooglePlacesProvider(env.GOOGLE_PLACES_API_KEY));
  const ig = instagramClient();
  const web = providers.find((p) => p.id === 'BRAVE_SEARCH');
  if (ig && web) providers.push(new InstagramProvider(web, ig));
  return providers;
}

function instagramClient() {
  if (env.DISCOVERY_MOCK || !env.INSTAGRAM_ACCESS_TOKEN || !env.INSTAGRAM_BUSINESS_ID || !env.INSTAGRAM_GRAPH_API_VERSION) return null;
  return new InstagramClient(env.INSTAGRAM_ACCESS_TOKEN, env.INSTAGRAM_BUSINESS_ID, env.INSTAGRAM_GRAPH_API_VERSION);
}

async function main() {
  const prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL, maxConnections: env.CONVERSATION_CONCURRENCY + 10 });
  // BullMQ requires maxRetriesPerRequest: null on worker connections.
  const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const control = new AgentControl(prisma, log);
  const ai = createAiService(prisma, env);
  const pool = new BrowserPool({ maxConcurrency: env.BROWSER_MAX_CONCURRENCY, channel: env.BROWSER_CHANNEL, log });
  const gate = new SearchGate(prisma, ai);
  const providers = discoveryProviders();
  const channels = new ChannelProvider(prisma, env);
  const gmail = await channels.gmail().catch(() => null);
  const addedAgents = await ensureSalesAgents(prisma).catch((err) => { log.warn({ err: String(err) }, 'could not seed sales agents'); return 0; });
  if (addedAgents) log.info({ addedAgents }, 'default vertical sales agents created');

  log.info(
    {
      aiMode: ai.isMock ? 'mock (no real AI, no cost)' : 'live',
      discovery: providers.length ? providers.map((p) => `${p.id}${p.isMock ? ' [MOCK]' : ''}`) : 'none configured',
      browser: env.BROWSER_CHANNEL ?? 'bundled chromium',
      email: channels.mailbox() ? `mailbox (${env.MAILBOX_ADDRESS})` : gmail ? `gmail (${gmail.address})` : env.CHANNELS_MOCK || env.NODE_ENV !== 'production' ? 'MOCK outbox (nothing is delivered)' : 'not connected',
      whatsapp: await channels
        .whatsapp()
        .then(async (w) => (w.isMock ? 'MOCK (nothing is delivered)' : await channels.whatsappProvider()))
        .catch(() => 'not configured'),
    },
    'worker configuration',
  );

  const queue = (name: QueueName) => new Queue(name, { connection, defaultJobOptions: DEFAULT_JOB_OPTIONS });
  const systemQueue = queue(QUEUES.SYSTEM);
  const discoveryQueue = queue(QUEUES.DISCOVERY);
  const researchQueue = queue(QUEUES.RESEARCH);
  const auditQueue = queue(QUEUES.AUDIT);
  const qualificationQueue = queue(QUEUES.QUALIFICATION);
  const conversationQueue = queue(QUEUES.CONVERSATION_INBOUND);
  const outreachQueue = queue(QUEUES.OUTREACH);
  const followUpQueue = queue(QUEUES.FOLLOW_UP);
  const meetingQueue = queue(QUEUES.MEETING);
  const storageDir = path.resolve(repoRoot, env.STORAGE_DIR);
  const pipelineDeps = { prisma, ai, control, log, gate, pool, providers, instagram: instagramClient(), researchQueue, auditQueue, qualificationQueue, outreachQueue, storageDir };
  const messagingDeps = { prisma, ai, control, log, env, channels, conversationQueue, outreachQueue, followUpQueue, qualificationQueue, meetingQueue, researchQueue };

  // Only queues with a real processor are registered. Later stages add theirs here.
  const processors: Partial<Record<QueueName, Processor>> = {
    [QUEUES.SYSTEM]: createSystemProcessor({ prisma, log, control, pool, discoveryQueue, ai, channels, env }),
    [QUEUES.DOCUMENT_PROCESSING]: createDocumentProcessor({ prisma, ai, control, log }),
    [QUEUES.DISCOVERY]: createDiscoveryProcessor(pipelineDeps),
    [QUEUES.RESEARCH]: createResearchProcessor(pipelineDeps),
    [QUEUES.AUDIT]: createAuditProcessor(pipelineDeps),
    [QUEUES.QUALIFICATION]: createQualificationProcessor(pipelineDeps),
    [QUEUES.CONVERSATION_INBOUND]: createConversationProcessor(messagingDeps),
    [QUEUES.OUTREACH]: createOutreachProcessor(messagingDeps),
    [QUEUES.FOLLOW_UP]: createFollowUpProcessor(messagingDeps),
    [QUEUES.MEETING]: createMeetingProcessor(messagingDeps),
  };

  const workers = Object.entries(processors).map(([name, processor]) => {
    const queueName = name as QueueName;
    const worker = new Worker(queueName, processor!, {
      connection,
      concurrency: queueName === QUEUES.CONVERSATION_INBOUND ? env.CONVERSATION_CONCURRENCY : QUEUE_CONCURRENCY[queueName],
      autorun: true,
      // Long browser jobs must not be considered stalled.
      lockDuration: queueName === QUEUES.AUDIT ? 300_000 : queueName === QUEUES.RESEARCH ? 180_000 : 60_000,
    });
    worker.on('failed', (job, err) =>
      log.error({ queue: queueName, jobId: job?.id, attempt: job?.attemptsMade, err: err.message }, 'job failed'),
    );
    worker.on('error', (err) => log.error({ queue: queueName, err: err.message }, 'worker error'));
    return worker;
  });

  await systemQueue.upsertJobScheduler('heartbeat', { every: 60_000 }, { name: 'heartbeat', data: {}, opts: { priority: JOB_PRIORITY.MAINTENANCE } });
  await systemQueue.upsertJobScheduler('opener-review', { pattern: '30 3 * * 1' }, { name: 'opener-review', data: {}, opts: { priority: JOB_PRIORITY.MAINTENANCE } });
  await systemQueue.upsertJobScheduler('backup-check', { pattern: '0 5 * * *' }, { name: 'backup-check', data: {}, opts: { priority: JOB_PRIORITY.MAINTENANCE } });
  await systemQueue.upsertJobScheduler('team-tick', { every: 60_000 }, { name: 'team-tick', data: {}, opts: { priority: JOB_PRIORITY.CONVERSATION } });
  await systemQueue.upsertJobScheduler('morning-report', { every: 10 * 60_000 }, { name: 'morning-report', data: {}, opts: { priority: JOB_PRIORITY.MAINTENANCE } });
  await systemQueue.upsertJobScheduler('campaign-tick', { every: 15 * 60_000 }, { name: 'campaign-tick', data: {}, opts: { priority: JOB_PRIORITY.MAINTENANCE } });

  await followUpQueue.upsertJobScheduler('follow-up-tick', { every: 5 * 60_000 }, { name: 'tick', data: {}, opts: { priority: JOB_PRIORITY.FOLLOW_UP } });
  await followUpQueue.upsertJobScheduler('whatsapp-tick', { every: 60_000 }, { name: 'whatsapp-tick', data: {}, opts: { priority: JOB_PRIORITY.FOLLOW_UP } });
  await meetingQueue.upsertJobScheduler('meetings-tick', { every: 15 * 60_000 }, { name: 'tick', data: {}, opts: { priority: JOB_PRIORITY.MEETING } });
  await conversationQueue.upsertJobScheduler('indiamart-pull', { every: 5 * 60_000 }, { name: 'indiamart-pull', data: {}, opts: { priority: JOB_PRIORITY.CONVERSATION } });
  await conversationQueue.upsertJobScheduler('mailbox-poll', { every: 60_000 }, { name: 'mailbox-poll', data: {}, opts: { priority: JOB_PRIORITY.CONVERSATION, attempts: 1 } });
  await conversationQueue.upsertJobScheduler('gmail-poll', { every: 2 * 60_000 }, { name: 'gmail-poll', data: {}, opts: { priority: JOB_PRIORITY.CONVERSATION } });

  log.info({ queues: Object.keys(processors) }, 'worker started');

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'shutting down: finishing active jobs');
    const timer = setTimeout(() => {
      log.error('graceful shutdown timed out; exiting');
      process.exit(1);
    }, 60_000);
    // close() waits for active jobs to finish; new jobs are not picked up.
    await Promise.allSettled(workers.map((w) => w.close()));
    await pool.close();
    await Promise.allSettled([systemQueue, discoveryQueue, researchQueue, auditQueue, qualificationQueue, conversationQueue, outreachQueue, followUpQueue, meetingQueue].map((q) => q.close()));
    await connection.quit();
    await prisma.$disconnect();
    clearTimeout(timer);
    log.info('shutdown complete');
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  log.fatal({ err: err instanceof Error ? err.message : err }, 'worker failed to start');
  process.exit(1);
});
