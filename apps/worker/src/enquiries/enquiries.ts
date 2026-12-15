import { type AiService, UNTRUSTED_CONTENT_POLICY, wrapUntrusted } from '@appzeto/ai';
import { alertTeamOnWhatsApp } from '../agents/signals';
import { enquiriesConfig, ingestEnquiry, type Prisma, type PrismaClient } from '@appzeto/database';
import { ENQUIRY_SOURCE_LABEL, extractContacts, indiaMartTime, JOB_PRIORITY, parseIndiaMartLead, type WorkerEnv } from '@appzeto/shared';
import type { ChannelProvider } from '../messaging/channels';
import type { Queue } from 'bullmq';
import type { Logger } from 'pino';
import { z } from 'zod';
import { enqueueQualification } from '../processors/pipeline';

export interface EnquiryDeps {
  prisma: PrismaClient;
  ai: AiService;
  log: Logger;
  env: WorkerEnv;
  conversationQueue: Queue;
  qualificationQueue: Queue;
  researchQueue?: Queue;
  /** For the team WhatsApp alert (alerts.config) */
  channels?: ChannelProvider;
}

const parsedSchema = z.object({
  name: z.string().nullable(),
  company: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  city: z.string().nullable(),
  country: z.string().nullable(),
  product: z.string().nullable(),
  message: z.string().nullable(),
});

/** Free text (an enquiry email, a pasted SMS) → fields. The text is untrusted: only data is extracted. */
async function parseText(deps: Pick<EnquiryDeps, 'ai'>, text: string) {
  const found = extractContacts(text);
  const res = await deps.ai.structured({
    route: 'background',
    operation: 'enquiry.parse',
    instructions: `${UNTRUSTED_CONTENT_POLICY}\nExtract the buyer's details from this enquiry (from a lead portal like IndiaMART, Justdial or Sulekha, a website form, or a message someone pasted). The buyer is the person asking for a product or service, never the portal itself or us ({{company}}). product = what they want, in a few words; message = their requirement in their words. Use null for anything not stated. Do not guess.`,
    input: wrapUntrusted(text, { source: 'enquiry', maxChars: 6_000 }),
    schema: parsedSchema,
    schemaName: 'enquiry',
    maxOutputTokens: 500,
    context: {},
    mock: () => ({
      name: null,
      company: null,
      email: found.emails[0] ?? null,
      phone: found.phones[0] ?? null,
      city: null,
      country: null,
      product: text.split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 120) ?? null,
      message: text.slice(0, 1_000),
    }),
  });
  const d = res.data;
  // Contact details must actually appear in the text: the model may not invent them.
  const inText = (v: string | null) => (v && text.replace(/\s+/g, '').includes(v.replace(/\s+/g, '')) ? v : null);
  return { ...d, email: inText(d.email) ?? found.emails[0] ?? null, phone: inText(d.phone) ?? found.phones[0] ?? null };
}

/** Parses (when needed) and ingests one enquiry, then queues research and scoring for its lead. */
export async function processEnquiry(deps: Omit<EnquiryDeps, 'env'>, enquiryId: string) {
  const e = await deps.prisma.enquiry.findUnique({ where: { id: enquiryId } });
  if (!e || e.status !== 'RECEIVED') return { skipped: `enquiry is ${e?.status ?? 'gone'}` };
  const raw = (e.raw ?? {}) as { text?: string };
  if (!e.phone && !e.email && raw.text) {
    try {
      const p = await parseText(deps, raw.text);
      await deps.prisma.enquiry.update({
        where: { id: e.id },
        data: { name: p.name, company: p.company, email: p.email, phone: p.phone, city: p.city, country: p.country, product: p.product?.slice(0, 300), message: p.message?.slice(0, 4_000) },
      });
    } catch (err) {
      await deps.prisma.enquiry.update({ where: { id: e.id }, data: { status: 'FAILED', error: (err as Error).message.slice(0, 500) } });
      throw err;
    }
  }
  const r = await ingestEnquiry(deps.prisma, e.id);
  if (!('leadId' in r) || !r.leadId) return r;
  const lead = await deps.prisma.lead.findUniqueOrThrow({ where: { id: r.leadId }, select: { companyId: true, company: { select: { name: true, country: true, website: true, researchedAt: true } } } });
  if (deps.channels) {
    const what = [ENQUIRY_SOURCE_LABEL[e.source as keyof typeof ENQUIRY_SOURCE_LABEL] ?? e.source, e.product, e.phone].filter(Boolean).join(' · ');
    await alertTeamOnWhatsApp({ ai: deps.ai, log: deps.log, channels: deps.channels }, [lead.company.name, `New enquiry: ${what}`, `/leads/${r.leadId}`], lead.company.country).catch(() => []);
  }
  if (deps.researchQueue && lead.company.website && !lead.company.researchedAt) {
    await deps.researchQueue.add('research', { companyId: lead.companyId, leadId: r.leadId, campaignId: r.campaignId ?? undefined }, { jobId: `research-${r.leadId}`, priority: JOB_PRIORITY.RESEARCH });
  } else {
    await enqueueQualification(deps.qualificationQueue, r.leadId, 'new enquiry');
  }
  return r;
}

/** Stores an enquiry once (same source + external id = duplicate) and queues it. */
export async function receiveEnquiry(deps: Pick<EnquiryDeps, 'prisma' | 'conversationQueue'>, data: Prisma.EnquiryUncheckedCreateInput) {
  try {
    const e = await deps.prisma.enquiry.create({ data });
    await deps.conversationQueue.add('enquiry', { enquiryId: e.id }, { jobId: `enquiry-${e.id}`, priority: JOB_PRIORITY.CONVERSATION });
    return { id: e.id, duplicate: false };
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') return { id: null, duplicate: true };
    throw err;
  }
}

interface IndiaMartResponse {
  CODE?: number | string;
  STATUS?: string;
  MESSAGE?: string;
  TOTAL_RECORDS?: number;
  RESPONSE?: Record<string, unknown>[] | Record<string, unknown>;
}

/**
 * Pulls new IndiaMART enquiries (Lead Manager Pull API). Runs on a 5-minute tick and pulls
 * at most every `pollMinutes` (IndiaMART blocks keys that call too often). The key never
 * appears in logs or errors.
 */
export async function pullIndiaMart(deps: EnquiryDeps) {
  const key = deps.env.INDIAMART_CRM_KEY;
  if (!key) return { skipped: 'INDIAMART_CRM_KEY not set' };
  const cfg = (await enquiriesConfig(deps.prisma)).indiamart;
  if (!cfg.enabled) return { skipped: 'IndiaMART is switched off' };
  const stored = await deps.prisma.systemSetting.findUnique({ where: { key: 'indiamart.cursor' } });
  const cur = (stored?.value ?? {}) as { lastPullAt?: string; lastEnd?: string; lastError?: string | null; lastCount?: number };
  const now = new Date();
  if (cur.lastPullAt && now.getTime() - new Date(cur.lastPullAt).getTime() < cfg.pollMinutes * 60_000 - 15_000) return { skipped: 'not due yet' };
  const earliest = now.getTime() - Math.min(cfg.lookbackHours, 167) * 3_600_000;
  const start = new Date(Math.max(earliest, cur.lastEnd ? new Date(cur.lastEnd).getTime() - 5 * 60_000 : earliest));
  const url = new URL(cfg.pullUrl);
  url.searchParams.set('glusr_crm_key', key);
  url.searchParams.set('start_time', indiaMartTime(start));
  url.searchParams.set('end_time', indiaMartTime(now));

  const save = (v: Record<string, unknown>) =>
    deps.prisma.systemSetting.upsert({ where: { key: 'indiamart.cursor' }, update: { value: { ...cur, ...v } as Prisma.InputJsonValue }, create: { key: 'indiamart.cursor', value: { ...cur, ...v } as Prisma.InputJsonValue } });
  let body: IndiaMartResponse;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    body = (await res.json().catch(() => ({ CODE: res.status, MESSAGE: `HTTP ${res.status}` }))) as IndiaMartResponse;
  } catch {
    await save({ lastPullAt: now.toISOString(), lastError: 'IndiaMART did not respond' });
    return { error: 'IndiaMART did not respond' };
  }
  const code = Number(body.CODE ?? 0);
  if (code !== 200 && code !== 204) {
    const msg = String(body.MESSAGE ?? body.STATUS ?? `code ${code}`).replace(key, '***').slice(0, 300);
    await save({ lastPullAt: now.toISOString(), lastError: msg });
    deps.log.warn({ code, msg }, 'IndiaMART pull refused');
    return { error: msg };
  }
  const records = Array.isArray(body.RESPONSE) ? body.RESPONSE : body.RESPONSE ? [body.RESPONSE] : [];
  let added = 0;
  for (const rec of records) {
    const f = parseIndiaMartLead(rec);
    const r = await receiveEnquiry(deps, { source: 'INDIAMART', externalId: f.externalId, raw: rec as Prisma.InputJsonValue, name: f.name, company: f.company, email: f.email, phone: f.phone, city: f.city, state: f.state, country: f.country, product: f.product, message: f.message });
    if (!r.duplicate) added++;
  }
  await save({ lastPullAt: now.toISOString(), lastEnd: now.toISOString(), lastError: null, lastCount: added });
  if (added) deps.log.info({ added }, 'IndiaMART enquiries pulled');
  return { records: records.length, added };
}
