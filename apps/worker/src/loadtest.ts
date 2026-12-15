/**
 * Load test: many prospects messaging at once, through the real inbound and reply code.
 *
 *   DATABASE_URL=postgres://.../appzeto_loadtest node dist/loadtest.js [prospects=60] [concurrency=12] [aiMs=4000]
 *
 * Safety: refuses any database whose name does not end in "_loadtest"; AI and channels are
 * forced to mock (nothing is sent, no AI cost); queues are in memory. The AI delay simulates
 * a real model's response time. Prints timings and checks every prospect got exactly one reply.
 */
import { createAiService } from '@appzeto/ai';
import { createPrismaClient, upsertCompanyAndLead } from '@appzeto/database';
import { loadEnv, type NormalizedInbound, workerEnvSchema } from '@appzeto/shared';
import type { Queue } from 'bullmq';
import pino from 'pino';
import { ingestInbound, replyToConversation } from './agents/conversation';
import { ChannelProvider } from './messaging/channels';

const MESSAGES = [
  'Hi, interested. Can you share more details about the app?',
  'haan bhai, kitna lagega pura app banane me?',
  'Please send the quotation, we want to start this month',
  'मुझे टैक्सी ऐप चाहिए, कितने में बनेगा?',
  'Do you have a demo I can see?',
  'theek hai, kab start kar sakte ho? budget 3 lakh hai',
  'What features does the delivery app have?',
  'Not now, maybe next year',
];

async function main() {
  const [n = 60, conc = 12, aiMs = 4000] = process.argv.slice(2).map(Number);
  process.env.AI_MODE = 'mock';
  process.env.CHANNELS_MOCK = 'true';
  const env = loadEnv(workerEnvSchema);
  const dbName = new URL(env.DATABASE_URL).pathname.replace(/^\//, '');
  if (!dbName.endsWith('_loadtest')) throw new Error(`Refusing to run against database "${dbName}": use a database named *_loadtest`);

  const log = pino({ level: 'warn' });
  const prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL, maxConnections: conc + 5 });
  const ai = createAiService(prisma, env);
  const structured = ai.structured.bind(ai);
  (ai as { structured: typeof structured }).structured = (async (...args: Parameters<typeof structured>) => {
    await new Promise((r) => setTimeout(r, aiMs * (0.6 + Math.random() * 0.8)));
    return structured(...args);
  }) as typeof structured;
  const channels = new ChannelProvider(prisma, env);

  // In-memory queues: replies run straight away (the 15 s debounce is skipped), everything else is counted.
  const replyJobs: { conversationId: string; messageId: string }[] = [];
  const counted: Record<string, number> = {};
  const fakeQueue = (name: string) =>
    ({
      add: async (job: string, data: { conversationId: string; messageId: string }) => {
        if (name === 'conv' && job === 'reply') replyJobs.push(data);
        else counted[`${name}:${job}`] = (counted[`${name}:${job}`] ?? 0) + 1;
        return { id: `${job}-${Date.now()}` };
      },
    }) as unknown as Queue;
  const deps = { prisma, ai, log, channels, conversationQueue: fakeQueue('conv'), outreachQueue: fakeQueue('outreach'), qualificationQueue: fakeQueue('qualification'), meetingQueue: fakeQueue('meeting') };

  // ── Seed prospects who opened a WhatsApp chat ──
  const run = Date.now().toString(36);
  const events: string[] = [];
  for (let i = 0; i < n; i++) {
    const phone = `+9190${String(Date.now() % 1e4).padStart(4, '0')}${String(i).padStart(4, '0')}`;
    const r = await upsertCompanyAndLead(prisma, { name: `Load Test ${run} #${i}`, city: 'Indore', country: 'IN' }, { source: 'MANUAL' });
    const contact = await prisma.contact.create({ data: { companyId: r.companyId, fullName: `Prospect ${i}`, phone, phoneE164: phone, source: 'MANUAL' } });
    await prisma.lead.update({ where: { id: r.leadId }, data: { primaryContactId: contact.id } });
    const text = MESSAGES[i % MESSAGES.length]!;
    const payload: NormalizedInbound = { channel: 'WHATSAPP', externalId: `lt-${run}-${i}`, threadId: phone, from: phone, fromName: `Prospect ${i}`, subject: null, text, rfcMessageId: null, references: [], headers: {}, receivedAt: new Date().toISOString(), isMock: true };
    const ev = await prisma.webhookEvent.create({ data: { provider: 'WHATSAPP', externalId: payload.externalId, eventType: 'message', signatureValid: true, payload: payload as never } });
    events.push(ev.id);
  }

  const pool = async <T>(items: T[], fn: (x: T) => Promise<unknown>) => {
    const times: number[] = [];
    let next = 0;
    let failed = 0;
    await Promise.all(
      Array.from({ length: Math.min(conc, items.length) }, async () => {
        while (next < items.length) {
          const item = items[next++]!;
          const t = Date.now();
          try {
            await fn(item);
          } catch (err) {
            failed++;
            log.error({ err: (err as Error).message }, 'job failed');
          }
          times.push(Date.now() - t);
        }
      }),
    );
    times.sort((a, b) => a - b);
    const pct = (p: number) => times[Math.min(times.length - 1, Math.floor((p / 100) * times.length))] ?? 0;
    return { failed, p50: pct(50), p95: pct(95), max: times.at(-1) ?? 0 };
  };

  const t0 = Date.now();
  const inbound = await pool(events, (id) => ingestInbound(deps, id));
  const t1 = Date.now();
  const replies = await pool(replyJobs, async (j) => {
    const runRow = await prisma.agentRun.create({ data: { agent: 'CONVERSATION', task: 'load test reply', status: 'RUNNING', startedAt: new Date() } });
    await replyToConversation(deps, j.conversationId, j.messageId, runRow.id);
  });
  const t2 = Date.now();

  const leadIds = (await prisma.lead.findMany({ where: { company: { name: { startsWith: `Load Test ${run}` } } }, select: { id: true } })).map((l) => l.id);
  const [outbound, ultra, langs] = await Promise.all([
    prisma.message.groupBy({ by: ['conversationId'], where: { direction: 'OUTBOUND', conversation: { leadId: { in: leadIds } } }, _count: { _all: true } }),
    prisma.lead.count({ where: { id: { in: leadIds }, ultraHotAt: { not: null } } }),
    prisma.contact.groupBy({ by: ['language'], where: { company: { name: { startsWith: `Load Test ${run}` } } }, _count: { _all: true } }),
  ]);
  const expectedUltra = Array.from({ length: n }, (_, i) => MESSAGES[i % MESSAGES.length]).filter((m) => /quotation|kab start|कितने में/.test(m!)).length;

  console.log(
    JSON.stringify(
      {
        prospects: n,
        concurrency: conc,
        simulatedAiMs: aiMs,
        inbound: { seconds: (t1 - t0) / 1000, ...inbound },
        replies: { queued: replyJobs.length, seconds: (t2 - t1) / 1000, ...replies },
        conversationsWithAReply: outbound.length,
        conversationsWithMoreThanOneReply: outbound.filter((o) => o._count._all > 1).length,
        ultraHot: { flagged: ultra, expected: expectedUltra },
        languages: Object.fromEntries(langs.map((l) => [l.language ?? 'unknown', l._count._all])),
        otherJobs: counted,
        throughputPerMinute: Math.round((replyJobs.length / ((t2 - t0) / 1000)) * 60),
      },
      null,
      2,
    ),
  );
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
