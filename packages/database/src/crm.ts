import { companyDedupeKey, normalizeCompanyName, normalizeEmail, registrableDomain } from '@appzeto/shared';
import { emitEvent } from './team';
import { pickDeskOwner } from './desks';
import type { DiscoverySource, EvidenceKind, Prisma, PrismaClient } from './generated/prisma/client';

export interface CompanyInput {
  name: string;
  website?: string | null;
  industry?: string | null;
  description?: string | null;
  country?: string | null;
  city?: string | null;
  address?: string | null;
  phone?: string | null;
}

export interface LeadInput {
  campaignId?: string | null;
  source: DiscoverySource;
  sourceUrl?: string | null;
  qualificationReason?: string | null;
  assignedToId?: string | null;
}

export interface EvidenceInput {
  kind: EvidenceKind;
  title: string;
  snippet: string;
  sourceUrl?: string | null;
  confidence: number;
}

export interface ContactInput {
  fullName?: string | null;
  title?: string | null;
  email?: string | null;
  phone?: string | null;
  isDecisionMaker?: boolean | null;
  source: DiscoverySource;
  sourceUrl?: string | null;
}

export interface UpsertResult {
  companyId: string;
  leadId: string;
  companyCreated: boolean;
  leadCreated: boolean;
}

type Db = PrismaClient | Prisma.TransactionClient;

function cleanWebsite(website?: string | null): string | null {
  if (!website) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`);
    return `${u.protocol}//${u.host}/`;
  } catch {
    return null;
  }
}

/**
 * Finds or creates the company (dedupe by registrable domain, else name + location), then
 * finds or creates its lead for the campaign. Existing data is only filled in, never
 * overwritten. Safe to call repeatedly with the same input (idempotent).
 */
export async function upsertCompanyAndLead(db: Db, company: CompanyInput, lead: LeadInput, evidence: EvidenceInput[] = []): Promise<UpsertResult> {
  const website = cleanWebsite(company.website);
  const domain = registrableDomain(website);
  const dedupeKey = companyDedupeKey({ domain, name: company.name, country: company.country, city: company.city });

  // A company first found without a website may later be found with one: match by name too.
  let existing = await db.company.findFirst({ where: { OR: [{ dedupeKey }, ...(domain ? [{ domain }] : [])] } });
  if (!existing && domain) {
    const byName = await db.company.findFirst({
      where: { dedupeKey: companyDedupeKey({ name: company.name, country: company.country, city: company.city }) },
    });
    if (byName && !byName.domain) {
      existing = await db.company.update({ where: { id: byName.id }, data: { domain, dedupeKey, website } });
    }
  }

  let companyCreated = false;
  if (!existing) {
    try {
      existing = await db.company.create({
        data: {
          name: company.name.trim().slice(0, 200),
          normalizedName: normalizeCompanyName(company.name),
          domain,
          dedupeKey,
          website,
          industry: company.industry ?? null,
          description: company.description ?? null,
          country: company.country ?? null,
          city: company.city ?? null,
          address: company.address ?? null,
          phone: company.phone ?? null,
        },
      });
      companyCreated = true;
    } catch (err) {
      // Lost a race with a concurrent insert of the same company.
      if ((err as { code?: string }).code !== 'P2002') throw err;
      existing = await db.company.findFirstOrThrow({ where: { OR: [{ dedupeKey }, ...(domain ? [{ domain }] : [])] } });
    }
  } else {
    const fill: Prisma.CompanyUpdateInput = {};
    for (const key of ['industry', 'description', 'country', 'city', 'address', 'phone'] as const) {
      if (!existing[key] && company[key]) fill[key] = company[key];
    }
    if (!existing.website && website) fill.website = website;
    if (Object.keys(fill).length) existing = await db.company.update({ where: { id: existing.id }, data: fill });
  }

  const campaignId = lead.campaignId ?? null;
  let leadRow = await db.lead.findFirst({ where: { companyId: existing.id, campaignId } });
  let leadCreated = false;
  if (!leadRow) {
    // New leads go to an owner on the desk of their country, unless the caller chose one.
    const ownerId = lead.assignedToId ?? (await pickDeskOwner(db, existing.country));
    try {
      leadRow = await db.lead.create({
        data: {
          companyId: existing.id,
          campaignId,
          discoverySource: lead.source,
          sourceUrl: lead.sourceUrl ?? null,
          qualificationReason: lead.qualificationReason ?? null,
          assignedToId: ownerId,
        },
      });
      leadCreated = true;
      await emitEvent(db, 'lead.created', leadRow.id);
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') throw err;
      leadRow = await db.lead.findFirstOrThrow({ where: { companyId: existing.id, campaignId } });
    }
  }

  for (const e of evidence) {
    const dup = await db.evidence.findFirst({ where: { leadId: leadRow.id, sourceUrl: e.sourceUrl ?? null, title: e.title } });
    if (!dup) {
      await db.evidence.create({
        data: { leadId: leadRow.id, kind: e.kind, title: e.title.slice(0, 300), snippet: e.snippet.slice(0, 2_000), sourceUrl: e.sourceUrl ?? null, confidence: e.confidence },
      });
    }
  }

  return { companyId: existing.id, leadId: leadRow.id, companyCreated, leadCreated };
}

/** Adds a contact unless the same email (or same name, when no email) already exists for the company. */
export async function upsertContact(db: Db, companyId: string, c: ContactInput): Promise<string | null> {
  const emailNormalized = normalizeEmail(c.email);
  if (!emailNormalized && !c.fullName && !c.phone) return null;
  const existing = emailNormalized
    ? await db.contact.findFirst({ where: { companyId, emailNormalized } })
    : await db.contact.findFirst({ where: { companyId, fullName: c.fullName ?? undefined, phone: c.phone ?? undefined } });
  if (existing) {
    const fill: Prisma.ContactUpdateInput = {};
    if (!existing.fullName && c.fullName) fill.fullName = c.fullName;
    if (!existing.title && c.title) fill.title = c.title;
    if (!existing.phone && c.phone) fill.phone = c.phone;
    if (existing.isDecisionMaker === null && c.isDecisionMaker != null) fill.isDecisionMaker = c.isDecisionMaker;
    if (Object.keys(fill).length) await db.contact.update({ where: { id: existing.id }, data: fill });
    return existing.id;
  }
  const created = await db.contact.create({
    data: {
      companyId,
      fullName: c.fullName ?? null,
      title: c.title ?? null,
      email: c.email ?? null,
      emailNormalized,
      phone: c.phone ?? null,
      phoneE164: c.phone && /^\+\d{8,15}$/.test(c.phone) ? c.phone : null,
      isDecisionMaker: c.isDecisionMaker ?? null,
      source: c.source,
      sourceUrl: c.sourceUrl ?? null,
    },
  });
  return created.id;
}
