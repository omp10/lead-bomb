import { randomUUID } from 'node:crypto';
import { normalizeEmail, PERMISSIONS, registrableDomain } from '@appzeto/shared';
import type { Prisma, PrismaClient, SuppressionReason } from './generated/prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

export interface SuppressTarget {
  email?: string | null;
  phoneE164?: string | null;
  domain?: string | null;
}

/** Returns the matching suppression (email, its domain, or phone), or null. */
export async function findSuppression(db: Db, t: SuppressTarget) {
  const email = normalizeEmail(t.email);
  const domain = t.domain ?? (email ? registrableDomain(email.split('@')[1]) : null);
  const or: Prisma.SuppressionWhereInput[] = [];
  if (email) or.push({ kind: 'EMAIL', value: email });
  if (domain) or.push({ kind: 'DOMAIN', value: domain });
  if (t.phoneE164) or.push({ kind: 'PHONE', value: t.phoneE164 });
  if (!or.length) return null;
  return db.suppression.findFirst({ where: { OR: or } });
}

/**
 * Stops all contact with an email address and/or phone number: records the suppression,
 * withdraws consent on matching contacts, cancels scheduled follow-ups and pending
 * approvals, and pauses the affected conversations. Idempotent.
 */
export async function suppressContact(db: Db, t: SuppressTarget, reason: SuppressionReason, source: string) {
  const email = normalizeEmail(t.email);
  const entries: { kind: 'EMAIL' | 'PHONE' | 'DOMAIN'; value: string }[] = [];
  if (email) entries.push({ kind: 'EMAIL', value: email });
  if (t.phoneE164) entries.push({ kind: 'PHONE', value: t.phoneE164 });
  if (t.domain) entries.push({ kind: 'DOMAIN', value: t.domain });
  for (const e of entries) {
    await db.suppression.upsert({ where: { kind_value: e }, create: { ...e, reason, source: source.slice(0, 200) }, update: {} });
  }

  const contactWhere: Prisma.ContactWhereInput = {
    OR: [...(email ? [{ emailNormalized: email }] : []), ...(t.phoneE164 ? [{ phoneE164: t.phoneE164 }] : []), ...(t.domain ? [{ company: { domain: t.domain } }] : [])],
  };
  if (!contactWhere.OR!.length) return { contacts: 0, followUpsCancelled: 0 };
  const contacts = await db.contact.findMany({ where: contactWhere, select: { id: true, companyId: true } });
  await db.contact.updateMany({ where: { id: { in: contacts.map((c) => c.id) } }, data: { consentStatus: 'WITHDRAWN', consentSource: `${reason}: ${source}`.slice(0, 200), consentAt: new Date() } });

  const conversations = await db.conversation.findMany({ where: { contactId: { in: contacts.map((c) => c.id) } }, select: { id: true, leadId: true } });
  const convIds = conversations.map((c) => c.id);
  const leadIds = [...new Set(conversations.map((c) => c.leadId))];
  const fu = await db.followUp.updateMany({
    where: { status: { in: ['SCHEDULED', 'PENDING_APPROVAL'] }, OR: [{ conversationId: { in: convIds } }, { leadId: { in: leadIds } }] },
    data: { status: 'CANCELLED', skipReason: `Suppressed (${reason})` },
  });
  await db.approval.updateMany({ where: { status: 'PENDING', leadId: { in: leadIds } }, data: { status: 'CANCELLED', decisionNote: `Contact suppressed (${reason})`, decidedAt: new Date() } });
  await db.message.updateMany({ where: { conversationId: { in: convIds }, status: { in: ['DRAFT', 'PENDING_APPROVAL', 'QUEUED'] } }, data: { status: 'REJECTED', error: `Suppressed (${reason})` } });
  await db.conversation.updateMany({ where: { id: { in: convIds } }, data: { mode: 'PAUSED', status: 'CLOSED' } });
  await db.auditLog.create({ data: { actorType: 'SYSTEM', action: 'compliance.suppress', metadata: { reason, source, email, phone: t.phoneE164 ?? null, domain: t.domain ?? null, contacts: contacts.length } } });
  return { contacts: contacts.length, followUpsCancelled: fu.count };
}

/**
 * Optimistic per-conversation lock: AI and humans must hold it to send, so they never
 * reply at the same time. Returns the token, or null if someone else holds it.
 */
export async function acquireConversationLock(db: Db, conversationId: string, ttlMs = 120_000): Promise<string | null> {
  const token = randomUUID();
  const now = new Date();
  const r = await db.conversation.updateMany({
    where: { id: conversationId, OR: [{ lockToken: null }, { lockExpiresAt: { lt: now } }] },
    data: { lockToken: token, lockExpiresAt: new Date(now.getTime() + ttlMs) },
  });
  return r.count === 1 ? token : null;
}

export async function releaseConversationLock(db: Db, conversationId: string, token: string) {
  await db.conversation.updateMany({ where: { id: conversationId, lockToken: token }, data: { lockToken: null, lockExpiresAt: null } });
}

/** Notifies the lead's assignee, or everyone who can see all leads when it is unassigned. */
export async function notifyLeadOwners(db: Db, leadId: string, n: { type: string; title: string; body: string; link?: string }) {
  const lead = await db.lead.findUnique({ where: { id: leadId }, select: { assignedToId: true } });
  const users = lead?.assignedToId
    ? [{ id: lead.assignedToId }]
    : await db.user.findMany({ where: { isActive: true, role: { permissions: { some: { permission: { key: PERMISSIONS.LEADS_READ_ALL } } } } }, select: { id: true } });
  if (!users.length) return 0;
  await db.notification.createMany({
    data: users.map((u) => ({ userId: u.id, type: n.type, title: n.title.slice(0, 200), body: n.body.slice(0, 1_000), link: n.link ?? `/leads/${leadId}` })),
  });
  return users.length;
}
