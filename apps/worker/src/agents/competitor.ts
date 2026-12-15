import type { AiService } from '@appzeto/ai';
import type { PrismaClient } from '@appzeto/database';
import { competitorType } from '@appzeto/shared';

const FOUND_BY_US = ['GOOGLE_PLACES', 'BRAVE_SEARCH', 'INSTAGRAM'];
const NOT_CONTACTED = ['NEW', 'RESEARCHING', 'QUALIFIED', 'UNQUALIFIED'];
const ACTION = 'lead.competitor';

/**
 * Takes a lead out when the business sells what we sell. Only leads the agents found themselves and
 * nobody has contacted: a competitor that writes to us first is still answered. Once per lead, so a
 * person who reopens it has the last word. Returns the reason, or null when the lead stays.
 */
export async function dropCompetitor(deps: { prisma: PrismaClient; ai: AiService }, leadId: string): Promise<string | null> {
  const lead = await deps.prisma.lead.findUnique({ where: { id: leadId }, select: { stage: true, discoverySource: true, company: { select: { name: true, profile: true } } } });
  if (!lead || !FOUND_BY_US.includes(lead.discoverySource) || !NOT_CONTACTED.includes(lead.stage)) return null;
  const { competitors } = await deps.ai.settings.get('company.profile');
  const profile = lead.company.profile as { summary?: string; isCompetitor?: boolean; isMock?: boolean } | null;
  // The AI read the site, so its answer counts; without it, the words the business uses about itself.
  const type = competitorType(lead.company.name, competitors) ?? (profile?.isMock ? competitorType(profile.summary, competitors) : null);
  if (!type && !(profile?.isCompetitor && !profile.isMock)) return null;
  if (await deps.prisma.auditLog.findFirst({ where: { action: ACTION, entityId: leadId }, select: { id: true } })) return null;
  const reason = `Competitor: ${type ? `"${type}"` : 'sells what we sell'}`;
  await deps.prisma.$transaction([
    deps.prisma.lead.update({ where: { id: leadId }, data: { stage: 'DISQUALIFIED', qualificationReason: reason } }),
    deps.prisma.auditLog.create({ data: { actorType: 'SYSTEM', action: ACTION, entityType: 'Lead', entityId: leadId, metadata: { reason } } }),
  ]);
  return reason;
}
