import { z } from 'zod';
import { sha256 } from './crypto';
import { SCORE_DIMENSIONS, type ScoreDimension, type ScoringConfig, type Signal, type SignalLevel, SIGNAL_LEVELS, type Signals, type Temperature } from './scoring';

/** A human's decision on one dimension. Always wins over the AI's signal. */
export const signalOverrideSchema = z.object({
  level: z.enum(SIGNAL_LEVELS),
  note: z.string().max(1_000),
  byUserId: z.string(),
  byName: z.string(),
  at: z.string(),
});
export type SignalOverride = z.infer<typeof signalOverrideSchema>;
export type SignalOverrides = Partial<Record<ScoreDimension, SignalOverride>>;

/** Shape of `LeadScore.signals`: what the AI extracted, what humans set, and provenance. */
export interface StoredSignals {
  ai: Signals;
  overrides: SignalOverrides;
  isMock: boolean;
  /** Evidence row ids cited per dimension (validated against the lead's evidence). */
  evidenceIds?: Partial<Record<ScoreDimension, string[]>>;
}

export const UNKNOWN_SIGNAL: Signal = { level: 'unknown', confidence: 0, evidence: [] };
export const UNKNOWN_SIGNALS: Signals = { need: UNKNOWN_SIGNAL, intent: UNKNOWN_SIGNAL, budget: UNKNOWN_SIGNAL, urgency: UNKNOWN_SIGNAL, authority: UNKNOWN_SIGNAL };

/** AI signals with human overrides applied. A human "unknown" clears the AI signal. */
export function effectiveSignals(ai: Signals, overrides: SignalOverrides = {}): Signals {
  const out = { ...ai };
  for (const d of SCORE_DIMENSIONS) {
    const o = overrides[d];
    if (o) out[d] = { level: o.level, confidence: o.level === 'unknown' ? 0 : 1, evidence: [`Set by ${o.byName}: ${o.note}`] };
  }
  return out;
}

/** Short, stable id of a scoring config, stored with each score so stale scores can be found. */
export function scoringConfigVersion(cfg: ScoringConfig): string {
  return sha256(JSON.stringify({ w: cfg.weights, t: cfg.thresholds, m: cfg.minConfidence })).slice(0, 12);
}

const TEMP_RANK: Record<Temperature | 'UNSCORED', number> = { UNSCORED: -1, COLD: 0, NORMAL: 1, WARM: 2, HOT: 3 };

export const PRE_CONTACT_STAGES = ['NEW', 'RESEARCHING', 'QUALIFIED', 'UNQUALIFIED'] as const;
type Stage = (typeof PRE_CONTACT_STAGES)[number] | 'CONTACTED' | 'ENGAGED' | 'NURTURING' | 'MEETING_BOOKED' | 'CONVERTED' | 'LOST' | 'DISQUALIFIED';

export interface StageRules {
  minTemperature: Temperature;
  minFitScore: number;
}

/** Optional per-campaign overrides stored in `Campaign.qualificationRules`. */
export const campaignQualificationRulesSchema = z
  .object({ minTemperature: z.enum(['HOT', 'WARM', 'NORMAL', 'COLD']), minFitScore: z.number().min(0).max(100) })
  .partial();

/**
 * New stage after scoring, or null for "leave it". Only leads that have not been
 * contacted move automatically; anything later in the funnel, and anything a human
 * disqualified, is never changed by scoring.
 */
export function decideStage(current: Stage, temperature: Temperature, fitScore: number | null, rules: StageRules): 'QUALIFIED' | 'UNQUALIFIED' | null {
  if (!(PRE_CONTACT_STAGES as readonly string[]).includes(current)) return null;
  const qualifies = TEMP_RANK[temperature] >= TEMP_RANK[rules.minTemperature] && (fitScore ?? 0) >= rules.minFitScore;
  const next = qualifies ? 'QUALIFIED' : 'UNQUALIFIED';
  return next === current ? null : next;
}

/** True when the lead reached `temperature` for the first time (it was cooler before). */
export function becameWarmer(previous: Temperature | 'UNSCORED' | null, next: Temperature): boolean {
  return TEMP_RANK[next] > TEMP_RANK[previous ?? 'UNSCORED'];
}

export const FIT_LEVEL_SCORE: Record<Exclude<SignalLevel, 'unknown'>, number> = { none: 0, low: 33, medium: 67, high: 100 };
