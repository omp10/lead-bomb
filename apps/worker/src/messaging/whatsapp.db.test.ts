import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { createAiService } from '@appzeto/ai';
import { applyWhatsAppStatus, campaignResults, createPrismaClient, enrollAudience, ensureSalesAgents, type PrismaClient, recordOptIn, suppressContact, whatsappAudience } from '@appzeto/database';
import { ChannelError } from '@appzeto/integrations';
import { type NormalizedInbound, SETTINGS } from '@appzeto/shared';
import { PGlite } from '@electric-sql/pglite';
// @ts-expect-error TypeScript's older module lookup cannot see this path; it exists at run time.
import { vector } from '@electric-sql/pglite/vector';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ingestInbound, pollMailbox, replyToConversation } from '../agents/conversation';
import { AgentControl } from '../runtime/agent-control';
import { sendMessage } from './send';
import { ChannelNotConnectedError } from './channels';
import { plainWebsiteProblem, refreshPendingTemplates, WEBSITE_CHECK_TEMPLATE } from './website-check';
import { draftWhatsAppFollowUp, whatsappTick } from './whatsapp';

/** The whole WhatsApp path against a real Postgres (in memory) with every migration applied. No network, no AI cost. */

const log = pino({ level: 'silent' });
const migrations = path.resolve(__dirname, '../../../../packages/database/prisma/migrations');
const proof = { method: 'in_person' as const, detail: 'Expo sheet', agreedOn: new Date('2026-12-01'), recordedBy: 'boss@example.com' };

interface Sent { to: string; text?: string; template?: string; params?: string[] }
const sent: Sent[] = [];
let failWith: ChannelError | null = null;
let n = 0;
const give = (s: Sent) => {
  if (failWith) throw failWith;
  sent.push(s);
  return Promise.resolve({ externalId: `wamid-${++n}`, isMock: true });
};
const channel = {
  isMock: true,
  sendText: async (to: string, text: string) => give({ to, text }),
  sendTemplate: async (to: string, template: string, _lang: string, params: string[]) => give({ to, template, params }),
};

type Job = { name: string; data: Record<string, string> };
const jobs: Job[] = [];
const queue = { add: async (name: string, data: Record<string, string>) => void jobs.push({ name, data }) };

let pg: PGlite;
let server: PGLiteSocketServer;
let prisma: PrismaClient;
let deps: any;
let runId: string;
let templateId: string;

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

/** Runs what the queues would run. */
async function drain() {
  const out: unknown[] = [];
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    if (job.name === 'send') out.push(await sendMessage(deps, job.data.messageId!));
    else if (job.name === 'reply') out.push(await replyToConversation(deps, job.data.conversationId!, job.data.messageId!, runId));
  }
  return out;
}

async function inbound(from: string, text: string) {
  const payload: NormalizedInbound = { channel: 'WHATSAPP', externalId: `in-${++n}`, threadId: from, from, fromName: null, subject: null, text, rfcMessageId: null, references: [], headers: {}, receivedAt: new Date().toISOString(), isMock: false } as unknown as NormalizedInbound;
  const ev = await prisma.webhookEvent.create({ data: { provider: 'WHATSAPP', externalId: payload.externalId, eventType: 'message.text', signatureValid: true, payload: payload as never } });
  return ingestInbound(deps, ev.id);
}

async function campaign(name: string, data: Record<string, unknown> = {}) {
  const c = await prisma.whatsAppCampaign.create({ data: { name, desk: 'india', status: 'ACTIVE', startedAt: new Date(), templateId, variables: ['first_name', 'text:a taxi app'], dailyLimit: 50, ...data } });
  await enrollAudience(prisma, c);
  return c;
}
const results = async (id: string) => (await campaignResults(prisma, [id]))[0]!;
const optIn = (last4: string, name: string) => recordOptIn(prisma, { phoneE164: `+91981234${last4}`, name, company: `${name} Cabs`, city: 'Indore' }, proof);

beforeAll(async () => {
  pg = await PGlite.create({ extensions: { vector } });
  for (const dir of readdirSync(migrations).filter((d) => /^\d/.test(d)).sort()) await pg.exec(readFileSync(path.join(migrations, dir, 'migration.sql'), 'utf8'));
  const port = await freePort();
  server = new PGLiteSocketServer({ db: pg, port, host: '127.0.0.1' });
  await server.start();
  // One connection: the in-memory server has one session, so two open transactions would mix.
  prisma = createPrismaClient({ databaseUrl: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable`, maxConnections: 1 });
  await ensureSalesAgents(prisma);
  await prisma.systemSetting.create({ data: { key: 'outreach.policy', value: { ...SETTINGS['outreach.policy'].default, sendWindow: { timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5, 6, 7], startHour: 0, endHour: 24 } } as never } });
  const env = { AI_MODE: 'mock', API_PUBLIC_URL: 'https://example.test', ENCRYPTION_KEY: 'x'.repeat(64) } as never;
  const ai = createAiService(prisma, env);
  deps = { prisma, ai, log, env, control: new AgentControl(prisma, log), channels: { whatsapp: async () => channel, whatsappProvider: async () => 'meta', email: async () => null, calendar: async () => { throw new ChannelNotConnectedError('Google Calendar is not connected'); } }, conversationQueue: queue, outreachQueue: queue, qualificationQueue: queue, meetingQueue: queue, researchQueue: queue, followUpQueue: queue };
  runId = (await prisma.agentRun.create({ data: { agent: 'CONVERSATION', task: 'test' } })).id;
  templateId = (await prisma.whatsAppTemplate.create({ data: { provider: 'meta', name: 'hello', language: 'en', category: 'MARKETING', status: 'APPROVED', body: 'Hi {{1}}, we build {{2}}. Interested?', blanks: ['1', '2'], buttons: [] } })).id;
}, 120_000);

afterAll(async () => {
  await prisma?.$disconnect();
  await server?.stop();
  await pg?.close();
});

describe('WhatsApp from opt-in to conversation', () => {
  let asha: string;
  let first: string;

  it('lists only people who agreed, on the right side of the panel', async () => {
    const r = await optIn('0001', 'Asha');
    asha = r.leadId!;
    expect(r.status).toBe('added');
    expect((await optIn('0001', 'Asha')).status).toBe('updated');
    await optIn('0002', 'Bina');
    await optIn('0003', 'Chand');
    expect((await recordOptIn(prisma, { phoneE164: '+971501234567', name: 'Omar' }, proof)).status).toBe('added');
    await suppressContact(prisma, { phoneE164: '+919812340009' }, 'OPT_OUT_REPLY', 'test');
    expect((await optIn('0009', 'Zed')).status).toBe('blocked');
    // Found online, never agreed
    const company = await prisma.company.findFirstOrThrow({ where: { name: 'Bina Cabs' } });
    await prisma.contact.create({ data: { companyId: company.id, fullName: 'Stranger', phoneE164: '+919812340008', source: 'MANUAL' } });
    expect((await whatsappAudience(prisma, { desk: 'india' })).map((p) => p.fullName).sort()).toEqual(['Asha', 'Bina', 'Chand']);
    expect((await whatsappAudience(prisma, { desk: 'international' })).map((p) => p.fullName)).toEqual(['Omar']);
    expect(await whatsappAudience(prisma, { desk: 'india', agentKey: 'nobody' })).toEqual([]);
  });

  it('sends the approved template first, within the daily limit, and once per person', async () => {
    const c = await campaign('First', { dailyLimit: 2 });
    first = c.id;
    expect(await whatsappTick(deps)).toMatchObject({ queued: 2 });
    await drain();
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ to: '+919812340001', template: 'hello', params: ['Asha', 'a taxi app'] });
    expect(await whatsappTick(deps)).toMatchObject({ queued: 0 });
    expect(await results(c.id)).toMatchObject({ people: 3, waiting: 1, sent: 2, delivered: 0 });
    await prisma.whatsAppCampaign.update({ where: { id: c.id }, data: { dailyLimit: 10 } });
    await whatsappTick(deps);
    await drain();
    expect(sent.map((s) => s.to)).toEqual(['+919812340001', '+919812340002', '+919812340003']);
    expect((await prisma.message.findFirstOrThrow({ where: { conversation: { leadId: asha } } })).body).toBe('Hi Asha, we build a taxi app. Interested?');
    await whatsappTick(deps);
    expect((await prisma.whatsAppCampaign.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('DONE');
  });

  it('records delivery updates in any order', async () => {
    const at = new Date();
    expect(await applyWhatsAppStatus(prisma, { ids: ['wamid-1'], status: 'read', at, error: null })).toBe(true);
    await applyWhatsAppStatus(prisma, { ids: ['wamid-1'], status: 'delivered', at, error: null });
    await applyWhatsAppStatus(prisma, { ids: ['wamid-2'], status: 'delivered', at, error: null });
    expect(await applyWhatsAppStatus(prisma, { ids: ['unknown'], status: 'read', at, error: null })).toBe(false);
    expect(await results(first)).toMatchObject({ sent: 3, delivered: 2, read: 1 });
  });

  it('answers with the AI when they reply, and plans one nudge for a quiet chat', async () => {
    sent.length = 0;
    expect(await inbound('+919812340001', 'Yes, tell me more about the app please')).toMatchObject({ note: 'AI reply queued' });
    await drain();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toBeTruthy();
    expect((await results(first)).replied).toBe(1);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: asha } })).stage).toBe('ENGAGED');
    const fu = await prisma.followUp.findFirstOrThrow({ where: { leadId: asha, status: 'SCHEDULED' } });
    expect(fu.scheduledFor.getTime()).toBeLessThan(Date.now() + 24 * 3_600_000);
    await draftWhatsAppFollowUp(deps, fu.id, runId);
    await drain();
    expect((await prisma.followUp.findUniqueOrThrow({ where: { id: fu.id } })).status).toBe('SENT');
  });

  it('introduces the AI once, in its first own message', async () => {
    const intro = 'AI assistant (a person can join any time)';
    sent.length = 0;
    await inbound('+919812340077', 'Hello, I need an app for my shop');
    await drain();
    await inbound('+919812340077', 'An ecommerce app for my own customers');
    await drain();
    expect(sent).toHaveLength(2);
    expect(sent[0]!.text).toContain(intro);
    expect(sent[1]!.text).not.toContain(intro);
  });

  it('still answers someone who wants a call when no calendar is connected', async () => {
    sent.length = 0;
    await inbound('+919812340066', 'I would like to schedule a call for a demo');
    expect(await drain()).toContainEqual(expect.objectContaining({ intent: 'meeting_request', queued: true }));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).not.toMatch(/\b1\)/);
  });

  it('stops for good when they say stop', async () => {
    sent.length = 0;
    await inbound('+919812340002', 'STOP');
    await drain();
    expect(sent).toHaveLength(0);
    expect((await results(first)).stopped).toBe(1);
    expect((await whatsappAudience(prisma, { desk: 'india' })).map((p) => p.fullName).sort()).toEqual(['Asha', 'Chand']);
    expect((await optIn('0002', 'Bina')).status).toBe('blocked');
  });

  it('does not send two openings close together', async () => {
    const c = await campaign('Second');
    expect(await whatsappTick(deps)).toMatchObject({ queued: 0 });
    const reasons = (await prisma.whatsAppCampaignRecipient.findMany({ where: { campaignId: c.id } })).map((r) => r.skipReason);
    expect(reasons).toHaveLength(2);
    expect(reasons).toContain('Already chatting with us');
    expect(reasons.some((r) => r?.startsWith('Got another opening message'))).toBe(true);
  });

  it('keeps people in line when the campaign is paused, and pauses itself when WhatsApp blocks the account', async () => {
    sent.length = 0;
    await optIn('0004', 'Dev');
    await optIn('0005', 'Esha');
    const c = await campaign('Third');
    await whatsappTick(deps);
    await prisma.whatsAppCampaign.update({ where: { id: c.id }, data: { status: 'PAUSED' } });
    await drain();
    expect(sent).toHaveLength(0);
    expect((await results(c.id)).waiting).toBe(2);
    await prisma.whatsAppCampaign.update({ where: { id: c.id }, data: { status: 'ACTIVE' } });
    await whatsappTick(deps);
    failWith = new ChannelError('Spam rate limit hit', false, '131048');
    const out = await drain();
    failWith = null;
    expect(out[0]).toMatchObject({ failed: 'Spam rate limit hit' });
    expect(out[1]).toMatchObject({ held: 'campaign is not running' });
    const after = await prisma.whatsAppCampaign.findUniqueOrThrow({ where: { id: c.id } });
    expect(after.status).toBe('PAUSED');
    expect(after.pausedReason).toContain('131048');
    expect(await results(c.id)).toMatchObject({ failed: 1, waiting: 1 });
  });

  it('sends the reminder template once to someone who never answered', async () => {
    sent.length = 0;
    await optIn('0006', 'Farah');
    const c = await campaign('Reminder', { followUpTemplateId: templateId, followUpVariables: ['first_name', 'text:a demo'], followUpAfterDays: 2 });
    await whatsappTick(deps);
    await drain();
    const fu = await prisma.followUp.findFirstOrThrow({ where: { status: 'SCHEDULED', conversation: { externalThreadId: '+919812340006' } } });
    expect(await draftWhatsAppFollowUp(deps, fu.id, runId)).toMatchObject({ template: true });
    await drain();
    expect(sent.filter((s) => s.to === '+919812340006').map((s) => s.params)).toEqual([['Farah', 'a taxi app'], ['Farah', 'a demo']]);
    expect(await prisma.followUp.count({ where: { status: 'SCHEDULED', conversation: { externalThreadId: '+919812340006' } } })).toBe(0);
    // Dev and Esha got it too: nothing had reached them before. Reminders are not counted as more people.
    expect((await results(c.id)).sent).toBe(3);
  });
});

describe('Call list', () => {
  it('sends the approved template even when they wrote to us today', async () => {
    const { leadId } = await optIn('0098', 'Kavi');
    const contact = await prisma.contact.findFirstOrThrow({ where: { phoneE164: { endsWith: '0098' } } });
    const conv = await prisma.conversation.create({ data: { leadId: leadId!, contactId: contact.id, channel: 'WHATSAPP', externalThreadId: contact.phoneE164, mode: 'AI', lastInboundAt: new Date() } });
    const m = await prisma.message.create({ data: { conversationId: conv.id, direction: 'OUTBOUND', authorType: 'HUMAN', body: 'WhatsApp opening template "x" (agreed on a phone call)', status: 'QUEUED', idempotencyKey: 'call-1', meta: { kind: 'human', source: 'call_list' } } });
    const t = await prisma.whatsAppTemplate.findFirstOrThrow({ where: { status: 'APPROVED' } });
    const real = deps.ai.settings.get.bind(deps.ai.settings);
    const ai = { ...deps.ai, settings: { get: async (k: string) => (k === 'outreach.policy' ? { ...((await real('outreach.policy')) as object), whatsappTemplate: { name: t.name, language: t.language, variables: t.blanks.map(() => 'first_name') } } : real(k as never)) } };
    // The automatic campaign may look at this person before the call-list message has gone out.
    const auto = await prisma.whatsAppCampaign.create({ data: { name: 'Automatic', desk: 'india', templateId: t.id, variables: t.blanks.map(() => 'first_name'), autoEnroll: true, status: 'ACTIVE', startedAt: new Date() } });
    await prisma.conversation.update({ where: { id: conv.id }, data: { lastInboundAt: null } });
    await whatsappTick({ ...deps, ai } as never);
    expect(await prisma.whatsAppCampaignRecipient.findFirst({ where: { campaignId: auto.id, contactId: contact.id } })).toMatchObject({ status: 'SKIPPED', messageId: null });
    await prisma.whatsAppCampaign.update({ where: { id: auto.id }, data: { status: 'PAUSED' } });
    await prisma.conversation.update({ where: { id: conv.id }, data: { lastInboundAt: new Date() } });
    for (let j = jobs.pop(); j; j = jobs.pop());
    expect(await sendMessage({ ...deps, ai } as never, m.id)).toMatchObject({ sent: true });
    const sent = await prisma.message.findUniqueOrThrow({ where: { id: m.id } });
    expect(sent.meta).toMatchObject({ template: { name: t.name } });
    expect(sent.body).not.toContain('agreed on a phone call');
  });
});

describe('Website message for people who agreed on a call', () => {
  it('says the clearest measured problem in plain words', () => {
    expect(plainWebsiteProblem(['HSTS header not set', 'Home page is heavy (6.2 MB)', 'Main content appears slowly on mobile (LCP 17.9 s)'])).toBe('on mobile, the main content took about 18 seconds to show in our test');
    expect(plainWebsiteProblem(['Main content appears slowly on mobile (LCP 3.1 s)', 'Home page is heavy (6.2 MB)'])).toContain('about 6 MB');
    expect(plainWebsiteProblem(['HSTS header not set', 'Main content appears slowly on desktop (LCP 13.4 s)'])).toBeNull();
  });

  it('is used once WhatsApp approves it, and only when we measured a clear problem', async () => {
    const real = deps.ai.settings.get.bind(deps.ai.settings);
    const ai = { ...deps.ai, settings: { get: async (k: string) => (k === 'outreach.policy' ? { ...((await real('outreach.policy')) as object), whatsappTemplate: { name: 'hello', language: 'en', variables: ['first_name', 'product'] } } : real(k as never)) } };
    const agreed = async (last4: string, name: string, title: string, days = 1) => {
      const leadId = (await optIn(last4, name)).leadId!;
      const contact = await prisma.contact.findFirstOrThrow({ where: { phoneE164: { endsWith: last4 } } });
      await prisma.websiteAudit.create({ data: { companyId: contact.companyId, url: 'https://x.test', status: 'SUCCEEDED', createdAt: new Date(Date.now() - days * 86_400_000), findings: { create: { title, category: 'PERFORMANCE', severity: 'HIGH', basis: 'CONFIRMED', evidence: 'e', businessImpact: 'b', recommendation: 'r', confidence: 0.9 } } } });
      const conv = await prisma.conversation.create({ data: { leadId, contactId: contact.id, channel: 'WHATSAPP', externalThreadId: contact.phoneE164, mode: 'AI' } });
      const m = await prisma.message.create({ data: { conversationId: conv.id, direction: 'OUTBOUND', authorType: 'HUMAN', body: 'note', status: 'QUEUED', idempotencyKey: `site-${last4}`, meta: { kind: 'human', source: 'call_list' } } });
      expect(await sendMessage({ ...deps, ai } as never, m.id)).toMatchObject({ sent: true });
      return (await prisma.message.findUniqueOrThrow({ where: { id: m.id } })).body;
    };
    const slow = 'Main content appears slowly on mobile (LCP 17.9 s)';
    const body = 'Hello, we are from Appzeto. As agreed, here is what we found on the {{1}} website: {{2}}. Interested?';
    await prisma.whatsAppTemplate.create({ data: { provider: 'meta', ...WEBSITE_CHECK_TEMPLATE, category: 'MARKETING', status: 'PENDING', body, blanks: ['1', '2'], namedBlanks: false, buttons: [] } });
    expect(await agreed('0201', 'Pia', slow)).toMatch(/^Hi Pia/);
    const env = { WHATSAPP_BUSINESS_ACCOUNT_ID: '1', WHATSAPP_ACCESS_TOKEN: 'a', WHATSAPP_GRAPH_API_VERSION: 'v23.0' };
    const list = async () => [{ ...WEBSITE_CHECK_TEMPLATE, category: 'MARKETING', status: 'APPROVED', body, namedBlanks: false, buttons: [], quality: null, unusable: null }];
    expect(await refreshPendingTemplates(prisma, env, Date.now(), list)).toBe(1);
    expect(await agreed('0202', 'Ravi', slow)).toBe('Hello, we are from Appzeto. As agreed, here is what we found on the Ravi Cabs website: on mobile, the main content took about 18 seconds to show in our test. Interested?');
    expect(await agreed('0203', 'Sia', 'HSTS header not set')).toMatch(/^Hi Sia/);
    expect(await agreed('0204', 'Tara', slow, 90)).toMatch(/^Hi Tara/);
  });
});

describe('Email through our own mailbox', () => {
  it('reads a reply once, on the right lead, and answers in the same thread', async () => {
    const leadId = (await optIn('0099', 'Maya')).leadId!;
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: leadId }, select: { companyId: true } });
    const contact = await prisma.contact.create({ data: { companyId: lead.companyId, fullName: 'Asha', email: 'asha@mayacabs.in', emailNormalized: 'asha@mayacabs.in', source: 'MANUAL' } });
    await prisma.lead.update({ where: { id: leadId }, data: { stage: 'CONTACTED', aiPaused: false } });
    const conv = await prisma.conversation.create({ data: { leadId, contactId: contact.id, channel: 'EMAIL', externalThreadId: '<root@appzeto.com>', subject: 'Your booking app', mode: 'AI' } });
    const mail = (id: string, from: string) => ({ externalId: id, threadId: '<root@appzeto.com>', rfcMessageId: `<${id}@mayacabs.in>`, references: ['<root@appzeto.com>'], from, fromName: 'Asha', to: 'hello@appzeto.com', subject: 'Re: Your booking app', text: 'Yes, please tell me more about the app', receivedAt: new Date(), headers: {} });
    const asked: unknown[] = [];
    const box = { address: 'hello@appzeto.com', inboxSince: async (since: unknown) => {
      asked.push(since);
      return since ? { state: { uidValidity: '7', lastUid: 12 }, restarted: false, messages: [mail('m11', 'asha@mayacabs.in'), mail('m12', 'hello@appzeto.com')] } : { state: { uidValidity: '7', lastUid: 10 }, restarted: true, messages: [] };
    } };
    const emails: { to: string; threadId?: string | null; inReplyTo?: string | null }[] = [];
    const smtp = { isMock: true, address: 'hello@appzeto.com', send: async (m: (typeof emails)[number]) => (emails.push(m), { externalId: '<a1@appzeto.com>', threadId: m.threadId!, rfcMessageId: '<a1@appzeto.com>', isMock: true }) };
    const d = { ...deps, channels: { ...deps.channels, mailbox: () => box, email: async () => smtp } };
    expect(await pollMailbox(d)).toEqual({ checked: 0, queued: 0 });
    expect(await pollMailbox(d)).toEqual({ checked: 2, queued: 1 });
    expect(asked[0]).toBeNull();
    expect(asked[1]).toMatchObject({ uidValidity: '7', lastUid: 10 });
    const job = jobs.pop()!;
    expect(await ingestInbound(d, job.data.webhookEventId!)).toMatchObject({ note: 'AI reply queued' });
    expect((await pollMailbox(d)).queued).toBe(0);
    const next = jobs.pop()!;
    await replyToConversation(d, conv.id, next.data.messageId!, runId);
    for (let job = jobs.pop(); job; job = jobs.pop()) if (job.name === 'send') await sendMessage(d, job.data.messageId!);
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ to: 'asha@mayacabs.in', threadId: '<root@appzeto.com>', inReplyTo: '<m11@mayacabs.in>' });
  });
});
