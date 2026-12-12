import { z } from 'zod';

/**
 * Deterministic lead scoring (ADR-005).
 *
 * The LLM only extracts *signals* (a level, a confidence and evidence quotes per dimension).
 * This module turns signals into scores. It is pure, so it is reproducible and testable,
 * and nothing on a prospect's website can talk it into a higher score.
 *
 * Unknown stays unknown: an `unknown` (or low-confidence) dimension earns 0 points and
 * lowers `completeness`; it is never filled in with a guess.
 */

export const SCORE_DIMENSIONS = ['need', 'intent', 'budget', 'urgency', 'authority'] as const;
export type ScoreDimension = (typeof SCORE_DIMENSIONS)[number];

export const SIGNAL_LEVELS = ['unknown', 'none', 'low', 'medium', 'high'] as const;
export type SignalLevel = (typeof SIGNAL_LEVELS)[number];

export const signalSchema = z.object({
  level: z.enum(SIGNAL_LEVELS),
  confidence: z.number().min(0).max(1),
  evidence: z.array(z.string()).default([]),
});
export type Signal = z.infer<typeof signalSchema>;

export const signalsSchema = z.object({
  need: signalSchema,
  intent: signalSchema,
  budget: signalSchema,
  urgency: signalSchema,
  authority: signalSchema,
});
export type Signals = z.infer<typeof signalsSchema>;

export const scoringConfigSchema = z.object({
  weights: z.object({
    need: z.number().min(0),
    intent: z.number().min(0),
    budget: z.number().min(0),
    urgency: z.number().min(0),
    authority: z.number().min(0),
  }),
  /** Minimum total score for each temperature; anything lower is COLD. */
  thresholds: z.object({ hot: z.number(), warm: z.number(), normal: z.number() }),
  /** Signals below this confidence are treated as unknown. */
  minConfidence: z.number().min(0).max(1),
});
export type ScoringConfig = z.infer<typeof scoringConfigSchema>;

export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  weights: { need: 25, intent: 25, budget: 20, urgency: 15, authority: 15 },
  thresholds: { hot: 80, warm: 60, normal: 35 },
  minConfidence: 0.4,
};

const LEVEL_FRACTION: Record<Exclude<SignalLevel, 'unknown'>, number> = {
  none: 0,
  low: 1 / 3,
  medium: 2 / 3,
  high: 1,
};

export type Temperature = 'HOT' | 'WARM' | 'NORMAL' | 'COLD';

export interface DimensionResult {
  dimension: ScoreDimension;
  weight: number;
  points: number;
  known: boolean;
  level: SignalLevel;
  confidence: number;
}

export interface ScoreResult {
  /** 0–100, weighted sum of all five dimensions. */
  total: number;
  /** 0–100, purchase intent only (intent + urgency), separate from product fit. */
  intentScore: number;
  temperature: Temperature;
  /** 0–1, share of the total weight backed by known signals. */
  completeness: number;
  /** 0–1, weight-averaged confidence of the known signals. */
  confidence: number;
  dimensions: DimensionResult[];
  unknownDimensions: ScoreDimension[];
  explanation: string;
}

export function validateScoringConfig(config: ScoringConfig): ScoringConfig {
  const parsed = scoringConfigSchema.parse(config);
  const sum = SCORE_DIMENSIONS.reduce((s, d) => s + parsed.weights[d], 0);
  if (Math.abs(sum - 100) > 1e-6) throw new Error(`Scoring weights must add up to 100 (got ${sum})`);
  const { hot, warm, normal } = parsed.thresholds;
  if (!(hot > warm && warm > normal && normal > 0 && hot <= 100)) {
    throw new Error('Thresholds must satisfy 100 >= hot > warm > normal > 0');
  }
  return parsed;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function classify(total: number, thresholds: ScoringConfig['thresholds']): Temperature {
  if (total >= thresholds.hot) return 'HOT';
  if (total >= thresholds.warm) return 'WARM';
  if (total >= thresholds.normal) return 'NORMAL';
  return 'COLD';
}

export function computeLeadScore(signals: Signals, config: ScoringConfig = DEFAULT_SCORING_CONFIG): ScoreResult {
  const cfg = validateScoringConfig(config);
  const parsed = signalsSchema.parse(signals);

  const dimensions: DimensionResult[] = SCORE_DIMENSIONS.map((dimension) => {
    const signal = parsed[dimension];
    const weight = cfg.weights[dimension];
    const known = signal.level !== 'unknown' && signal.confidence >= cfg.minConfidence;
    const points = known ? weight * LEVEL_FRACTION[signal.level as Exclude<SignalLevel, 'unknown'>] : 0;
    return { dimension, weight, points, known, level: known ? signal.level : 'unknown', confidence: signal.confidence };
  });

  const total = round1(dimensions.reduce((s, d) => s + d.points, 0));
  const knownWeight = dimensions.filter((d) => d.known).reduce((s, d) => s + d.weight, 0);
  const confidence =
    knownWeight === 0
      ? 0
      : dimensions.filter((d) => d.known).reduce((s, d) => s + d.confidence * d.weight, 0) / knownWeight;

  const intentDims = dimensions.filter((d) => d.dimension === 'intent' || d.dimension === 'urgency');
  const intentWeight = intentDims.reduce((s, d) => s + d.weight, 0);
  const intentScore = intentWeight === 0 ? 0 : round1((intentDims.reduce((s, d) => s + d.points, 0) / intentWeight) * 100);

  const temperature = classify(total, cfg.thresholds);
  const unknownDimensions = dimensions.filter((d) => !d.known).map((d) => d.dimension);

  const parts = dimensions.map((d) =>
    d.known ? `${d.dimension} ${d.level} (${round1(d.points)}/${d.weight})` : `${d.dimension} unknown (0/${d.weight})`,
  );
  const explanation =
    `${temperature} at ${total}/100: ${parts.join(', ')}.` +
    (unknownDimensions.length ? ` Unknown: ${unknownDimensions.join(', ')} — score may rise as these are learned.` : '');

  return {
    total,
    intentScore,
    temperature,
    completeness: round1(knownWeight) / 100,
    confidence: Math.round(confidence * 100) / 100,
    dimensions,
    unknownDimensions,
    explanation,
  };
}
