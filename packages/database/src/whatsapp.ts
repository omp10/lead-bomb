import { countryFromPhone, OPT_IN_METHODS, type OptInMethod, parseSetting, SETTINGS, type TemplateSend, whatsappErrorAction, websiteFromEmail } from '@appzeto/shared';
import { upsertCompanyAndLead, upsertContact } from './crm';
import { deskSql } from './desks';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import { findSuppression, notifyLeadOwners, suppressContact } from './messaging';

type Db = PrismaClient | Prisma.TransactionClient;

export async function whatsappConfig(db: Db) {
  const row = await db.systemSetting.findUnique({ where: { key: 'whatsapp.config' } });
  try {
    if (row) return parseSetting('whatsapp.config', row.value);
  } catch {
    /* fall back to defaults */
  }
  return SETTINGS['whatsapp.config'].default;
}

/* ───────────── Who may be messaged first ───────────── */

export interface AudiencePerson {
  contactId: string;
  leadId: string;
  phoneE164: string;
  fullName: string | null;
  companyName: string;
  city: string | null;
}

/**
 * People who agreed to WhatsApp messages and may get a campaign: opt-in on record, not on the
 * do-not-contact list, an open lead. One row per number. With a campaign, people already in it are left out.
 */
export async function whatsappAudience(db: Db, q: { desk: 'india' | 'international'; agentKey?: string | null; campaignId?: string; limit?: number }): Promise<AudiencePerson[]> {
  return db.$queryRaw<AudiencePerson[]>(Prisma.sql`
    SELECT DISTINCT ON (c."phoneE164") c."id" AS "contactId", l."id" AS "leadId", c."phoneE164", c."fullName", co."name" AS "companyName", co."city"
    FROM "Contact" c
    JOIN "Company" co ON co."id" = c."companyId"
    JOIN "Lead" l ON l."companyId" = co."id" AND l."stage" NOT IN ('LOST', 'DISQUALIFIED', 'CONVERTED')
    LEFT JOIN "Campaign" ca ON ca."id" = l."campaignId"
    LEFT JOIN "SalesAgent" a ON a."id" = ca."agentId"
    WHERE c."phoneE164" IS NOT NULL AND c."consentStatus" = 'GRANTED' AND ${deskSql(q.desk)}
      ${q.agentKey ? Prisma.sql`AND a."key" = ${q.agentKey}` : Prisma.empty}
      AND NOT EXISTS (SELECT 1 FROM "Contact" w WHERE w."phoneE164" = c."phoneE164" AND w."consentStatus" = 'WITHDRAWN')
      AND NOT EXISTS (SELECT 1 FROM "Suppression" s WHERE (s."kind" = 'PHONE' AND s."value" = c."phoneE164") OR (s."kind" = 'DOMAIN' AND s."value" = co."domain") OR (s."kind" = 'EMAIL' AND s."value" = c."emailNormalized"))
      AND NOT EXISTS (SELECT 1 FROM "User" u WHERE u."phoneE164" = c."phoneE164")
      ${q.campaignId ? Prisma.sql`AND NOT EXISTS (SELECT 1 FROM "WhatsAppCampaignRecipient" r WHERE r."campaignId" = ${q.campaignId} AND r."phoneE164" = c."phoneE164")` : Prisma.empty}
    ORDER BY c."phoneE164", l."updatedAt" DESC
    LIMIT ${q.limit ?? 20_000}`);
}

/** Adds everyone who qualifies now. Returns how many were added. */
export async function enrollAudience(db: Db, c: { id: string; desk: string; agentKey: string | null }): Promise<number> {
  const people = await whatsappAudience(db, { desk: c.desk as 'india' | 'international', agentKey: c.agentKey, campaignId: c.id });
  if (!people.length) return 0;
  const r = await db.whatsAppCampaignRecipient.createMany({ data: people.map((p) => ({ campaignId: c.id, leadId: p.leadId, contactId: p.contactId, phoneE164: p.phoneE164 })), skipDuplicates: true });
  return r.count;
}

/* ───────────── Recording opt-ins ───────────── */

export interface OptInPerson {
  phoneE164: string;
  name?: string | null;
  company?: string | null;
  city?: string | null;
  email?: string | null;
  website?: string | null;
}

export type OptInResult = { status: 'added' | 'updated' | 'blocked'; leadId?: string; companyId?: string; needsResearch?: boolean };

/**
 * Records that one person agreed to WhatsApp messages, with the proof, and makes sure there is a
 * lead to talk to. Someone who asked us to stop stays stopped, whatever the list says.
 */
export async function recordOptIn(db: PrismaClient, p: OptInPerson, proof: { method: OptInMethod; detail: string; agreedOn: Date; recordedBy: string; campaignId?: string | null }): Promise<OptInResult> {
  const known = await db.contact.findMany({ where: { phoneE164: p.phoneE164 }, orderBy: { updatedAt: 'desc' }, include: { company: { select: { id: true, domain: true, leads: { select: { id: true }, orderBy: { updatedAt: 'desc' }, take: 1 } } } } });
  const teammate = await db.user.count({ where: { phoneE164: p.phoneE164 } });
  if (teammate || known.some((k) => k.consentStatus === 'WITHDRAWN') || (await findSuppression(db, { phoneE164: p.phoneE164, email: p.email, domain: known[0]?.company.domain }))) return { status: 'blocked' };
  const consent = { consentStatus: 'GRANTED' as const, consentAt: proof.agreedOn, consentSource: `${OPT_IN_METHODS[proof.method]}: ${proof.detail} (recorded by ${proof.recordedBy})`.slice(0, 200) };

  const existing = known.find((k) => k.company.leads.length);
  if (existing) {
    await db.contact.update({ where: { id: existing.id }, data: { ...consent, ...(existing.fullName ? {} : { fullName: p.name ?? null }) } });
    return { status: 'updated', leadId: existing.company.leads[0]!.id, companyId: existing.company.id };
  }
  return db.$transaction(async (tx) => {
    const name = p.name?.trim() || null;
    const up = await upsertCompanyAndLead(
      tx,
      // The last digits keep two people with the same name apart (companies are matched by name).
      { name: p.company?.trim() || `${name ?? p.phoneE164} (${p.phoneE164.slice(-4)})`, website: p.website || websiteFromEmail(p.email), city: p.city, country: countryFromPhone(p.phoneE164) ?? 'India', phone: p.phoneE164 },
      { campaignId: proof.campaignId ?? null, source: 'CSV_IMPORT', qualificationReason: `Agreed to WhatsApp messages: ${OPT_IN_METHODS[proof.method]}` },
    );
    const contactId = await upsertContact(tx, up.companyId, { fullName: name, email: p.email, phone: p.phoneE164, source: 'CSV_IMPORT' });
    const contact = await tx.contact.findUniqueOrThrow({ where: { id: contactId! }, select: { phoneE164: true } });
    // The same e-mail may already be on file with another number: the number they agreed with is the one we use.
    if (contact.phoneE164 !== p.phoneE164) await tx.contact.update({ where: { id: contactId! }, data: { phone: p.phoneE164, phoneE164: p.phoneE164 } });
    await tx.contact.update({ where: { id: contactId! }, data: consent });
    await tx.lead.updateMany({ where: { id: up.leadId, primaryContactId: null }, data: { primaryContactId: contactId } });
    return { status: 'added' as const, leadId: up.leadId, companyId: up.companyId, needsResearch: up.leadCreated && Boolean(p.website || websiteFromEmail(p.email)) };
  });
}

/* ───────────── Chats ───────────── */

/** The one WhatsApp chat with this number, made when missing. */
export async function whatsappConversation(db: Db, p: { leadId: string; contactId: string; phoneE164: string }) {
  const existing =
    (await db.conversation.findUnique({ where: { channel_externalThreadId: { channel: 'WHATSAPP', externalThreadId: p.phoneE164 } } })) ??
    (await db.conversation.findFirst({ where: { channel: 'WHATSAPP', contactId: p.contactId }, orderBy: { lastMessageAt: { sort: 'desc', nulls: 'last' } } }));
  return existing ?? db.conversation.create({ data: { leadId: p.leadId, contactId: p.contactId, channel: 'WHATSAPP', externalThreadId: p.phoneE164, mode: 'AI' } });
}

/** Templates used in the last 24 hours, waiting ones included: what WhatsApp's own limit counts. */
export function templatesLast24h(db: Db, campaignId?: string) {
  return db.message.count({
    where: {
      direction: 'OUTBOUND',
      status: { in: ['QUEUED', 'SENT', 'DELIVERED', 'READ'] },
      createdAt: { gte: new Date(Date.now() - 86_400_000) },
      ...(campaignId ? { meta: { path: ['waCampaignId'], equals: campaignId } } : { meta: { path: ['template', 'name'], string_starts_with: '' } }),
    },
  });
}

/* ───────────── When WhatsApp says no ───────────── */

export async function pauseWhatsAppCampaigns(db: Db, where: Prisma.WhatsAppCampaignWhereInput, reason: string) {
  const campaigns = await db.whatsAppCampaign.findMany({ where: { ...where, status: 'ACTIVE' }, select: { id: true, name: true, createdById: true } });
  for (const c of campaigns) {
    const r = await db.whatsAppCampaign.updateMany({ where: { id: c.id, status: 'ACTIVE' }, data: { status: 'PAUSED', pausedReason: reason.slice(0, 300) } });
    if (r.count && c.createdById) await db.notification.create({ data: { userId: c.createdById, type: 'whatsapp.paused', title: `WhatsApp campaign "${c.name}" paused`.slice(0, 200), body: reason.slice(0, 1_000), link: '/whatsapp' } });
  }
  return campaigns.length;
}

/** Acts on a delivery error, found while sending or reported later: stop, pause, or nothing. */
export async function onWhatsAppFailure(db: Db, f: { phoneE164: string | null; code: string | null | undefined; templateName?: string | null }) {
  const action = whatsappErrorAction(f.code);
  if (action.kind === 'stopped' && f.phoneE164) await suppressContact(db, { phoneE164: f.phoneE164 }, 'OPT_OUT_REPLY', 'stopped our marketing messages in WhatsApp');
  if (action.kind === 'halt') {
    // 132xxx and 131064 are about one template; the rest are about the whole number.
    const oneTemplate = /^132|^131064$/.test(f.code!) && f.templateName;
    await pauseWhatsAppCampaigns(db, oneTemplate ? { OR: [{ template: { name: f.templateName! } }, { followUpTemplate: { name: f.templateName! } }] } : {}, `${action.reason} (code ${f.code}). Check WhatsApp Manager before starting it again.`);
  }
  return action.kind;
}

const RANK: Record<string, number> = { SENT: 1, DELIVERED: 2, READ: 3 };

/** Applies one delivery update from a provider. Late and repeated updates change nothing. */
export async function applyWhatsAppStatus(db: Db, s: { ids: string[]; status: string; at: Date; error: string | null; errorCode?: string | null }): Promise<boolean> {
  const msg = await db.message.findFirst({
    where: { direction: 'OUTBOUND', conversation: { channel: 'WHATSAPP' }, OR: [{ externalId: { in: s.ids } }, { id: { in: s.ids } }] },
    select: { id: true, status: true, meta: true, conversation: { select: { leadId: true, contact: { select: { phoneE164: true } }, lead: { select: { company: { select: { name: true } } } } } } },
  });
  if (!msg) return false;
  const next = s.status.toUpperCase();
  const before = RANK[msg.status] ?? 0;
  if (next === 'FAILED') {
    if (before >= 2) return true;
    const changed = await db.message.updateMany({ where: { id: msg.id, status: { notIn: ['DELIVERED', 'READ', 'FAILED'] } }, data: { status: 'FAILED', error: `${s.error ?? 'WhatsApp delivery failed'}${s.errorCode ? ` (code ${s.errorCode})` : ''}`.slice(0, 500) } });
    if (!changed.count) return true;
    const meta = (msg.meta ?? {}) as { template?: TemplateSend; kind?: string };
    const kind = await onWhatsAppFailure(db, { phoneE164: msg.conversation.contact?.phoneE164 ?? null, code: s.errorCode, templateName: meta.template?.name });
    // One undelivered chat answer needs a person; campaign messages are counted on the WhatsApp page instead.
    if (kind === 'none' && !meta.template) await notifyLeadOwners(db, msg.conversation.leadId, { type: 'inbox.not_delivered', title: `WhatsApp message to ${msg.conversation.lead.company.name} was not delivered`, body: s.error ?? 'WhatsApp gave no reason.' });
  } else if ((RANK[next] ?? 0) > before && msg.status !== 'REJECTED') {
    await db.message.update({ where: { id: msg.id }, data: { status: next as 'SENT' | 'DELIVERED' | 'READ', ...(next === 'DELIVERED' ? { deliveredAt: s.at } : next === 'READ' ? { readAt: s.at } : {}) } });
  }
  return true;
}

/* ───────────── Results ───────────── */

export interface CampaignResult {
  campaignId: string;
  people: number;
  waiting: number;
  skipped: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  replied: number;
  stopped: number;
  hot: number;
  warm: number;
  meetings: number;
}

/** The numbers of each campaign, counted from the messages themselves. People, not messages. */
export async function campaignResults(db: Db, campaignIds: string[]): Promise<CampaignResult[]> {
  if (!campaignIds.length) return [];
  return db.$queryRaw<CampaignResult[]>(Prisma.sql`
    WITH r AS (
      SELECT r."campaignId", r."status" AS rs, m."status" AS ms, l."temperature" AS t,
        m."sentAt" IS NOT NULL AND EXISTS (SELECT 1 FROM "Message" i WHERE i."conversationId" = m."conversationId" AND i."direction" = 'INBOUND' AND i."createdAt" > m."sentAt") AS replied,
        m."sentAt" IS NOT NULL AND EXISTS (SELECT 1 FROM "Suppression" s WHERE s."kind" = 'PHONE' AND s."value" = r."phoneE164" AND s."createdAt" > m."sentAt") AS stopped,
        m."sentAt" IS NOT NULL AND EXISTS (SELECT 1 FROM "Meeting" g WHERE g."leadId" = r."leadId" AND g."createdAt" > m."sentAt" AND g."status" NOT IN ('PROPOSED', 'CANCELLED')) AS met
      FROM "WhatsAppCampaignRecipient" r
      JOIN "Lead" l ON l."id" = r."leadId"
      LEFT JOIN "Message" m ON m."id" = r."messageId"
      WHERE r."campaignId" IN (${Prisma.join(campaignIds)}))
    SELECT "campaignId", count(*)::int AS people,
      count(*) FILTER (WHERE rs = 'WAITING' OR ms = 'QUEUED')::int AS waiting,
      count(*) FILTER (WHERE rs = 'SKIPPED' OR ms = 'REJECTED')::int AS skipped,
      count(*) FILTER (WHERE ms IN ('SENT', 'DELIVERED', 'READ'))::int AS sent,
      count(*) FILTER (WHERE ms IN ('DELIVERED', 'READ'))::int AS delivered,
      count(*) FILTER (WHERE ms = 'READ')::int AS read,
      count(*) FILTER (WHERE ms = 'FAILED')::int AS failed,
      count(*) FILTER (WHERE replied)::int AS replied,
      count(*) FILTER (WHERE stopped)::int AS stopped,
      count(*) FILTER (WHERE replied AND t = 'HOT')::int AS hot,
      count(*) FILTER (WHERE replied AND t = 'WARM')::int AS warm,
      count(*) FILTER (WHERE met)::int AS meetings
    FROM r GROUP BY 1`);
}
