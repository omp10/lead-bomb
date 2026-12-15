import { countryFromPhone, ENQUIRY_SOURCE_LABEL, type EnquirySourceId, type FormRaw, normalizePhone, parseSetting, routeEnquiry, SETTINGS, websiteFromEmail } from '@appzeto/shared';
import { upsertCompanyAndLead, upsertContact } from './crm';
import type { DiscoverySource, PrismaClient } from './generated/prisma/client';
import { notifyLeadOwners } from './messaging';

const LEAD_SOURCE: Record<EnquirySourceId, DiscoverySource> = {
  INDIAMART: 'INDIAMART',
  JUSTDIAL: 'JUSTDIAL',
  SULEKHA: 'SULEKHA',
  WEBSITE: 'INBOUND',
  WEBHOOK: 'INBOUND',
  EMAIL: 'INBOUND',
  MANUAL: 'MANUAL',
  WHATSAPP: 'INBOUND',
  REFERRAL: 'INBOUND',
  WEBCHAT: 'INBOUND',
};

export async function enquiriesConfig(db: PrismaClient) {
  const stored = await db.systemSetting.findUnique({ where: { key: 'enquiries.config' } });
  try {
    if (stored) return parseSetting('enquiries.config', stored.value);
  } catch {
    /* fall back to defaults */
  }
  return SETTINGS['enquiries.config'].default;
}

/**
 * Turns a stored enquiry (fields already filled) into a lead: routed to the right sales agent's
 * campaign, with the buyer as a contact, the enquiry as buying-intent evidence and their
 * requirement as a verified fact. Owners are told at once: enquiry buyers ask several sellers.
 * Deterministic: no AI. Returns the lead id so the caller can queue research and scoring.
 */
export async function ingestEnquiry(db: PrismaClient, enquiryId: string) {
  const e = await db.enquiry.findUnique({ where: { id: enquiryId } });
  if (!e || e.status !== 'RECEIVED') return { skipped: `enquiry is ${e?.status ?? 'gone'}` };
  const phone = normalizePhone(e.phone);
  if (!phone && !e.email) {
    await db.enquiry.update({ where: { id: e.id }, data: { status: 'IGNORED', error: 'No phone number or email in the enquiry' } });
    return { skipped: 'no contact details' };
  }
  const cfg = await enquiriesConfig(db);
  // Agents made in the panel have no routing rule yet: their name and business types serve as keywords.
  const agents = await db.salesAgent.findMany({ orderBy: { sortOrder: 'asc' } });
  const rules = agents.map((a) => cfg.routing.find((r) => r.agentKey === a.key) ?? { agentKey: a.key, keywords: [a.name.replace(/ agent$/i, ''), ...a.industries] });
  const agentKey = routeEnquiry([e.product, e.message].filter(Boolean).join(' '), rules, cfg.fallbackAgentKey);
  const agent = agents.find((a) => a.key === agentKey) ?? (agents.length === 1 ? agents[0]! : null);
  const country = e.country || countryFromPhone(phone) || 'India';
  const campaigns = agent ? await db.campaign.findMany({ where: { agentId: agent.id, status: { in: ['ACTIVE', 'PAUSED'] } }, orderBy: { createdAt: 'asc' } }) : [];
  const sameCountry = campaigns.filter((c) => c.countries.some((x) => x.toLowerCase() === country.toLowerCase()));
  const campaign =
    sameCountry.find((c) => e.city && c.cities.some((x) => x.toLowerCase() === e.city!.toLowerCase())) ?? sameCountry.find((c) => c.status === 'ACTIVE') ?? sameCountry[0] ?? campaigns[0] ?? null;

  const label = ENQUIRY_SOURCE_LABEL[e.source as EnquirySourceId];
  const what = e.product || e.message?.slice(0, 80) || 'an enquiry';
  // The last digits keep two people with the same name apart (companies are matched by name).
  const person = e.name?.trim();
  const hint = [e.city, person && phone ? phone.slice(-4) : null].filter(Boolean).join(', ');
  const companyName = e.company?.trim() || `${person || phone || e.email}${hint ? ` (${hint})` : ''}`;
  const up = await upsertCompanyAndLead(
    db,
    // A website visitor may type anybody's details, and the AI answers them in the same window: their
    // lead is always a new one, so nothing we know about an existing customer can be drawn out.
    { name: e.source === 'WEBCHAT' ? `${person || 'Visitor'} (web chat ${e.id.slice(-5)})` : companyName, website: e.source === 'WEBCHAT' ? null : websiteFromEmail(e.email), city: e.city, country, address: e.state, phone },
    { campaignId: campaign?.id ?? null, source: LEAD_SOURCE[e.source as EnquirySourceId], qualificationReason: `${label} enquiry: ${what}`.slice(0, 500) },
    [{ kind: 'BUYING_INTENT', title: `${label} enquiry: ${what}`.slice(0, 300), snippet: (e.message || e.product || '').slice(0, 2_000), sourceUrl: null, confidence: 0.95 }],
  );
  const contactId = await upsertContact(db, up.companyId, { fullName: e.name, email: e.email, phone, source: LEAD_SOURCE[e.source as EnquirySourceId] });
  const lead = await db.lead.findUniqueOrThrow({ where: { id: up.leadId }, select: { primaryContactId: true } });
  await db.lead.update({ where: { id: up.leadId }, data: { nextActionAt: new Date(), ...(contactId && !lead.primaryContactId ? { primaryContactId: contactId } : {}) } });
  const requirement = [e.product, e.message].filter(Boolean).join(': ').slice(0, 500);
  if (requirement) await db.leadFact.create({ data: { leadId: up.leadId, key: 'requirement', value: requirement, confidence: 0.95, isVerified: true } });
  const raw = (e.raw ?? {}) as Partial<FormRaw>;
  if (raw.via === 'form' && raw.referrer) {
    await db.leadFact.create({ data: { leadId: up.leadId, key: 'referred_by', value: raw.referrer.name, confidence: 1, isVerified: true } });
  }
  // They ticked "reply on WhatsApp" on our own form. An earlier opt-out is never overridden.
  if (raw.via === 'form' && raw.whatsappOptIn && contactId) {
    await db.contact.updateMany({ where: { id: contactId, consentStatus: 'UNKNOWN' }, data: { consentStatus: 'GRANTED', consentSource: 'Website enquiry form', consentAt: new Date() } });
  }
  await db.enquiry.update({ where: { id: e.id }, data: { status: 'PROCESSED', leadId: up.leadId, agentKey: agent?.key ?? null, error: null } });
  await notifyLeadOwners(db, up.leadId, {
    type: 'lead.enquiry',
    title: `New ${label} enquiry: ${companyName}`.slice(0, 200),
    body: `${what}${e.city ? ` · ${e.city}` : ''}${phone ? ` · ${phone}` : ''}. Call within 5 minutes: buyers usually ask several companies.${up.leadCreated ? '' : ' (They have contacted us before.)'}`,
    link: `/leads/${up.leadId}`,
  });
  return { leadId: up.leadId, leadCreated: up.leadCreated, agentKey: agent?.key ?? null, campaignId: campaign?.id ?? null };
}
