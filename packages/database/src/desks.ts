import { deskFor, type DesksConfig, HOME_COUNTRY, countrySpellings, parseSetting, pickOwner, SETTINGS } from '@appzeto/shared';
import { Prisma, type PrismaClient } from './generated/prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

const CLOSED = ['LOST', 'DISQUALIFIED', 'CONVERTED'] as const;

export async function desksConfig(db: Db): Promise<DesksConfig> {
  const row = await db.systemSetting.findUnique({ where: { key: 'desks.config' } });
  try {
    if (row) return parseSetting('desks.config', row.value);
  } catch {
    /* fall back to defaults */
  }
  return SETTINGS['desks.config'].default;
}

async function activeOwners(db: Db, ownerIds: string[]) {
  if (!ownerIds.length) return { ids: [], open: new Map<string, number>() };
  const users = new Set((await db.user.findMany({ where: { id: { in: ownerIds }, isActive: true }, select: { id: true } })).map((u) => u.id));
  const ids = ownerIds.filter((id) => users.has(id));
  const counts = await db.lead.groupBy({ by: ['assignedToId'], where: { assignedToId: { in: ids }, stage: { notIn: [...CLOSED] } }, _count: { _all: true } });
  return { ids, open: new Map(counts.map((c) => [c.assignedToId!, c._count._all])) };
}

/** The desk owner a new lead from this country goes to; null when the desk has no active owner. */
export async function pickDeskOwner(db: Db, country?: string | null): Promise<string | null> {
  const { ids, open } = await activeOwners(db, (await desksConfig(db))[deskFor(country)].ownerIds);
  return pickOwner(ids, open);
}

const homeSpellings = () => [...countrySpellings(HOME_COUNTRY), ''];

/** The same filter for hand-written SQL; the Company table must be joined as "co". */
export function deskSql(desk: 'india' | 'international'): Prisma.Sql {
  const home = homeSpellings();
  return desk === 'international' ? Prisma.sql`(co."country" IS NOT NULL AND co."country" <> ALL(${home}::text[]))` : Prisma.sql`(co."country" IS NULL OR co."country" = ANY(${home}::text[]))`;
}

/** Database filter for one desk (unknown countries count as India). */
export function deskWhere(desk: 'india' | 'international'): Prisma.LeadWhereInput {
  const home = homeSpellings();
  return desk === 'international' ? { company: { country: { not: null, notIn: home } } } : { company: { OR: [{ country: null }, { country: { in: home } }] } };
}

/** Shares out open leads that have no owner yet. Leads someone already owns are never moved. */
export async function assignUnownedLeads(db: PrismaClient) {
  const cfg = await desksConfig(db);
  const out = { india: 0, international: 0, withoutOwner: 0 };
  const leads = await db.lead.findMany({ where: { assignedToId: null, stage: { notIn: [...CLOSED] } }, select: { id: true, company: { select: { country: true } } }, orderBy: { createdAt: 'asc' } });
  const owners = { india: await activeOwners(db, cfg.india.ownerIds), international: await activeOwners(db, cfg.international.ownerIds) };
  for (const l of leads) {
    const desk = deskFor(l.company.country);
    const id = pickOwner(owners[desk].ids, owners[desk].open);
    if (!id) {
      out.withoutOwner++;
      continue;
    }
    const r = await db.lead.updateMany({ where: { id: l.id, assignedToId: null }, data: { assignedToId: id } });
    if (!r.count) continue;
    // Owners may sit on both desks: keep both counts in step.
    for (const d of [owners.india, owners.international]) if (d.ids.includes(id)) d.open.set(id, (d.open.get(id) ?? 0) + 1);
    out[desk]++;
  }
  return out;
}
