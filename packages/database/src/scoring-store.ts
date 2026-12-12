import {
  becameWarmer,
  campaignQualificationRulesSchema,
  computeLeadScore,
  decideStage,
  effectiveSignals,
  PERMISSIONS,
  type ScoreResult,
  type ScoringConfig,
  scoringConfigVersion,
  type SignalOverrides,
  type Signals,
  type StageRules,
  type StoredSignals,
  UNKNOWN_SIGNALS,
} from '@appzeto/shared';
import type { Prisma, PrismaClient } from './generated/prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

export interface ApplyScoreInput {
  leadId: string;
  /** New AI signals; omit to keep the stored ones (overrides / rescoring). */
  aiSignals?: Signals;
  evidenceIds?: StoredSignals['evidenceIds'];
  isMock?: boolean;
  /** Replaces the stored overrides when given. */
  overrides?: SignalOverrides;
  /** Product fit of the primary offering; omit to keep the current value. */
  fitScore?: number | null;
  reason: string;
  changedById?: string;
  agentRunId?: string;
  config: ScoringConfig;
  rules: StageRules & { notifyOn: ('HOT' | 'WARM')[] };
}

export interface ApplyScoreResult {
  score: ScoreResult;
  previousTotal: number | null;
  previousTemperature: string | null;
  stage: string;
  stageChanged: boolean;
  notified: number;
}

/**
 * The single place a lead's score changes. Deterministic: the stored signals plus human
 * overrides go through `computeLeadScore`; the result, a history row, the cached lead
 * fields and (for leads not yet contacted) the stage are written together.
 * Call it inside a transaction.
 */
export async function applyLeadScore(db: Db, input: ApplyScoreInput): Promise<ApplyScoreResult> {
  const lead = await db.lead.findUniqueOrThrow({
    where: { id: input.leadId },
    include: { score: true, company: { select: { name: true } }, campaign: { select: { qualificationRules: true } } },
  });
  const stored = (lead.score?.signals ?? null) as StoredSignals | null;
  const next: StoredSignals = {
    ai: input.aiSignals ?? stored?.ai ?? UNKNOWN_SIGNALS,
    overrides: input.overrides ?? stored?.overrides ?? {},
    isMock: input.isMock ?? stored?.isMock ?? false,
    evidenceIds: input.evidenceIds ?? stored?.evidenceIds,
  };
  const score = computeLeadScore(effectiveSignals(next.ai, next.overrides), input.config);
  const fitScore = input.fitScore !== undefined ? input.fitScore : (lead.fitScore ?? null);

  const data = {
    total: score.total,
    intentScore: score.intentScore,
    fitScore,
    temperature: score.temperature,
    completeness: score.completeness,
    confidence: score.confidence,
    signals: next as unknown as Prisma.InputJsonValue,
    dimensions: score.dimensions as unknown as Prisma.InputJsonValue,
    explanation: score.explanation,
    configVersion: scoringConfigVersion(input.config),
    computedAt: new Date(),
  };
  await db.leadScore.upsert({ where: { leadId: lead.id }, create: { leadId: lead.id, ...data }, update: data });

  const previousTotal = lead.score?.total ?? null;
  const previousTemperature = lead.score?.temperature ?? null;
  if (previousTotal !== score.total || previousTemperature !== score.temperature || input.changedById) {
    await db.leadScoreHistory.create({
      data: {
        leadId: lead.id,
        previousTotal,
        newTotal: score.total,
        previousTemperature,
        newTemperature: score.temperature,
        reason: input.reason.slice(0, 500),
        signals: next as unknown as Prisma.InputJsonValue,
        changedById: input.changedById ?? null,
        agentRunId: input.agentRunId ?? null,
      },
    });
  }

  // Campaign rules may be stricter or looser than the global defaults.
  const campaignRules = campaignQualificationRulesSchema.safeParse(lead.campaign?.qualificationRules ?? {});
  const rules: StageRules = { ...input.rules, ...(campaignRules.success ? campaignRules.data : {}) };
  const newStage = decideStage(lead.stage, score.temperature, fitScore, rules);
  await db.lead.update({
    where: { id: lead.id },
    data: {
      totalScore: score.total,
      intentScore: score.intentScore,
      fitScore,
      temperature: score.temperature,
      ...(newStage ? { stage: newStage } : {}),
      qualificationReason: score.explanation.slice(0, 1_000),
    },
  });

  // Tell the sales team the first time a lead reaches a notify-worthy temperature.
  let notified = 0;
  const notifyTemp = input.rules.notifyOn.find((t) => t === score.temperature);
  if (notifyTemp && becameWarmer(previousTemperature as never, score.temperature)) {
    const users = lead.assignedToId
      ? [{ id: lead.assignedToId }]
      : await db.user.findMany({
          where: { isActive: true, role: { permissions: { some: { permission: { key: PERMISSIONS.LEADS_READ_ALL } } } } },
          select: { id: true },
        });
    if (users.length) {
      await db.notification.createMany({
        data: users.map((u) => ({
          userId: u.id,
          type: `lead.${score.temperature.toLowerCase()}`,
          title: `${lead.company.name} is now ${score.temperature} (${score.total}/100)${next.isMock ? ' [mock signals]' : ''}`,
          body: score.explanation.slice(0, 1_000),
          link: `/leads/${lead.id}`,
        })),
      });
      notified = users.length;
    }
  }

  return { score, previousTotal, previousTemperature, stage: newStage ?? lead.stage, stageChanged: Boolean(newStage), notified };
}
