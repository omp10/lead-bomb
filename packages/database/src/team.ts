import { deskFor, type EngineEventType, localDayHour, parseSetting, type Permission, PERMISSIONS, type SettingKey, SETTINGS, type SettingValue } from '@appzeto/shared';
import { desksConfig } from './desks';
import type { Prisma, PrismaClient } from './generated/prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;
const CLOSED = ['LOST', 'DISQUALIFIED', 'CONVERTED'] as const;

async function setting<K extends SettingKey>(db: Db, key: K): Promise<SettingValue<K>> {
  const row = await db.systemSetting.findUnique({ where: { key } });
  try {
    if (row) return parseSetting(key, row.value) as SettingValue<K>;
  } catch {
    /* fall back to the default */
  }
  return SETTINGS[key].default as SettingValue<K>;
}

/* ───────────── People ───────────── */

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  timezone: string;
  phoneE164: string | null;
  permissions: Permission[];
}

/** An active user with their current permissions (read now, not from a token). */
export async function teamMember(db: Db, where: { id: string } | { phoneE164: string }): Promise<TeamMember | null> {
  const u = await db.user.findFirst({
    where: { ...where, isActive: true },
    select: { id: true, name: true, email: true, timezone: true, phoneE164: true, role: { select: { permissions: { select: { permission: { select: { key: true } } } } } } },
  });
  return u ? { id: u.id, name: u.name, email: u.email, timezone: u.timezone, phoneE164: u.phoneE164, permissions: u.role.permissions.map((p) => p.permission.key as Permission) } : null;
}

/** The leads this person may see: all, or their own plus any hot lead handed to them. */
export function visibleLeads(m: Pick<TeamMember, 'id' | 'permissions'>): Prisma.LeadWhereInput {
  if (!m.permissions.includes(PERMISSIONS.LEADS_READ)) return { id: { in: [] } };
  return m.permissions.includes(PERMISSIONS.LEADS_READ_ALL) ? {} : { OR: [{ assignedToId: m.id }, { hotAlerts: { some: { notifiedIds: { has: m.id } } } }] };
}

/* ───────────── The day in short: morning report, "today" on WhatsApp, Claude ───────────── */

export async function daySummary(db: Db, m: TeamMember) {
  const now = new Date();
  const scope = visibleLeads(m);
  const today = localDayHour(m.timezone, now).day;
  const [upcoming, hot, hotCount, toCall, approvals] = await Promise.all([
    db.meeting.findMany({
      where: { lead: { is: scope }, status: { in: ['CONFIRMED', 'RESCHEDULED'] }, endsAt: { gte: now }, startsAt: { lte: new Date(now.getTime() + 24 * 3_600_000) } },
      orderBy: { startsAt: 'asc' },
      take: 20,
      select: { id: true, startsAt: true, meetLink: true, lead: { select: { id: true, company: { select: { name: true } } } } },
    }),
    db.lead.findMany({ where: hotWhere(scope), orderBy: [{ ultraHotAt: { sort: 'desc', nulls: 'last' } }, { totalScore: { sort: 'desc', nulls: 'last' } }], take: 5, select: hotSelect }),
    db.lead.count({ where: hotWhere(scope) }),
    db.lead.count({
      where: {
        AND: [scope],
        stage: { in: ['NEW', 'RESEARCHING', 'QUALIFIED', 'UNQUALIFIED', 'NURTURING'] },
        company: { phone: { not: null }, contacts: { none: { email: { not: null }, emailStatus: { notIn: ['BOUNCED', 'INVALID'] } } } },
        conversations: { none: { channel: 'WHATSAPP' } },
      },
    }),
    m.permissions.includes(PERMISSIONS.APPROVALS_DECIDE) ? db.approval.count({ where: { status: 'PENDING', OR: [{ lead: { is: scope } }, ...(m.permissions.includes(PERMISSIONS.LEADS_READ_ALL) ? [{ leadId: null }] : [])] } }) : 0,
  ]);
  return { day: today, meetings: upcoming.filter((x) => localDayHour(m.timezone, x.startsAt).day === today), hot, hotCount, toCall, approvals };
}

export const hotWhere = (scope: Prisma.LeadWhereInput): Prisma.LeadWhereInput => ({
  AND: [scope, { OR: [{ temperature: 'HOT' }, { ultraHotAt: { gte: new Date(Date.now() - 72 * 3_600_000) } }] }],
  stage: { notIn: [...CLOSED, 'MEETING_BOOKED'] },
});
export const hotSelect = {
  id: true, stage: true, temperature: true, totalScore: true, ultraHotAt: true, ultraHotReason: true, qualificationReason: true,
  company: { select: { name: true, city: true, country: true, phone: true } },
  campaign: { select: { agent: { select: { name: true } } } },
} satisfies Prisma.LeadSelect;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One short paragraph and the details as lines; plain text for WhatsApp and the notification. */
export function describeDay(s: Awaited<ReturnType<typeof daySummary>>, timezone: string) {
  const time = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }).format(d);
  const short = [plural(s.meetings.length, 'meeting'), plural(s.hotCount, 'hot lead'), plural(s.toCall, 'call'), ...(s.approvals ? [plural(s.approvals, 'approval')] : [])].join(', ');
  const lines = [
    ...s.meetings.slice(0, 5).map((x) => `${time(x.startsAt)} ${x.lead.company.name}`),
    ...s.hot.map((l) => `Hot: ${l.company.name}${l.company.city ? `, ${l.company.city}` : ''}${l.company.phone ? ` (${l.company.phone})` : ''}`),
  ];
  return { short, lines };
}

/* ───────────── Ultra-hot leads: one person, then the next ───────────── */

/** Who is told, in order: the lead's owner, the desk's owners, then the other sales reps. */
export async function handOnOrder(db: Db, leadId: string): Promise<string[]> {
  const lead = await db.lead.findUnique({ where: { id: leadId }, select: { assignedToId: true, company: { select: { country: true } } } });
  if (!lead) return [];
  const desks = await desksConfig(db);
  const desk = desks[deskFor(lead.company.country)].ownerIds;
  const otherDesk = deskFor(lead.company.country) === 'india' ? desks.international.ownerIds : desks.india.ownerIds;
  const users = await db.user.findMany({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true, isSalesRep: true } });
  const active = new Set(users.map((u) => u.id));
  // Someone who only works on the other desk is not asked to take this one.
  const reps = users.filter((u) => u.isSalesRep && (desk.includes(u.id) || !otherDesk.includes(u.id))).map((u) => u.id);
  return [...new Set([...(lead.assignedToId ? [lead.assignedToId] : []), ...desk, ...reps])].filter((id) => active.has(id));
}

/** True when a person has acted on the lead since the alert: replied, took over, paused, called, noted, booked or closed it. */
export async function hotAlertAnswered(db: Db, a: { leadId: string; createdAt: Date }): Promise<boolean> {
  const lead = await db.lead.findUnique({
    where: { id: a.leadId },
    select: {
      stage: true, aiPaused: true,
      conversations: { where: { OR: [{ mode: { in: ['HUMAN', 'PAUSED'] } }, { messages: { some: { authorType: 'HUMAN', createdAt: { gt: a.createdAt } } } }] }, select: { id: true }, take: 1 },
      notes: { where: { authorId: { not: null }, createdAt: { gt: a.createdAt } }, select: { id: true }, take: 1 },
    },
  });
  return !lead || lead.aiPaused || [...CLOSED, 'MEETING_BOOKED'].includes(lead.stage) || lead.conversations.length > 0 || lead.notes.length > 0;
}

/* ───────────── Events for n8n ───────────── */

/**
 * Puts an event in the outbox when an address is set and the type is switched on. The worker
 * posts it. Never throws: a reporting problem must not stop the sale.
 */
export async function emitEvent(db: Db, type: EngineEventType, leadId: string, extra: Record<string, unknown> = {}): Promise<boolean> {
  try {
    const cfg = await setting(db, 'events.config');
    if (!cfg.url || !cfg.types.includes(type)) return false;
    const l = await db.lead.findUnique({
      where: { id: leadId },
      select: {
        id: true, stage: true, temperature: true, totalScore: true, discoverySource: true,
        company: { select: { name: true, website: true, phone: true, industry: true, city: true, country: true } },
        primaryContact: { select: { fullName: true, email: true, phoneE164: true } },
        assignedTo: { select: { name: true, email: true } },
        campaign: { select: { name: true, agent: { select: { key: true, name: true } } } },
      },
    });
    if (!l) return false;
    const { company, primaryContact, assignedTo, campaign, ...lead } = l;
    const payload = { type, occurredAt: new Date().toISOString(), lead, company, contact: primaryContact, owner: assignedTo, agent: campaign?.agent ?? null, campaign: campaign?.name ?? null, ...extra };
    await db.engineEvent.create({ data: { type, payload: payload as unknown as Prisma.InputJsonValue } });
    return true;
  } catch {
    return false;
  }
}
