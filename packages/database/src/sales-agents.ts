import { DEFAULT_SALES_AGENTS } from '@appzeto/shared';
import type { PrismaClient } from './generated/prisma/client';

/** Inserts the default vertical agents that are missing (not on installs for other companies); never overwrites edits. Returns how many were added. */
export async function ensureSalesAgents(db: PrismaClient): Promise<number> {
  const starter = await db.systemSetting.findUnique({ where: { key: 'company.starterContent' } });
  if (starter?.value === false) return 0;
  const existing = new Set((await db.salesAgent.findMany({ select: { key: true } })).map((a) => a.key));
  const missing = DEFAULT_SALES_AGENTS.filter((a) => !existing.has(a.key));
  if (missing.length) await db.salesAgent.createMany({ data: missing, skipDuplicates: true });
  return missing.length;
}

/** The agent's switch for a campaign's desk: India (home) or International. */
export function agentEnabledFor(agent: { enabledIndia: boolean; enabledInternational: boolean } | null | undefined, international: boolean) {
  if (!agent) return true;
  return international ? agent.enabledInternational : agent.enabledIndia;
}
