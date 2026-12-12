import { describe, expect, it } from 'vitest';
import { computeLeadScore, DEFAULT_SCORING_CONFIG, type Signals, validateScoringConfig } from './scoring';

const sig = (level: Signals['need']['level'], confidence = 0.9): Signals['need'] => ({ level, confidence, evidence: [] });

const allHigh: Signals = {
  need: sig('high'),
  intent: sig('high'),
  budget: sig('high'),
  urgency: sig('high'),
  authority: sig('high'),
};

describe('computeLeadScore', () => {
  it('scores a fully qualified lead as HOT at 100', () => {
    const r = computeLeadScore(allHigh);
    expect(r.total).toBe(100);
    expect(r.temperature).toBe('HOT');
    expect(r.completeness).toBe(1);
    expect(r.unknownDimensions).toEqual([]);
  });

  it('never invents points for unknown dimensions', () => {
    const r = computeLeadScore({ ...allHigh, budget: sig('unknown', 0), authority: sig('unknown', 0) });
    expect(r.total).toBe(65); // 25 + 25 + 15
    expect(r.temperature).toBe('WARM');
    expect(r.completeness).toBe(0.65);
    expect(r.unknownDimensions).toEqual(['budget', 'authority']);
    expect(r.explanation).toContain('Unknown: budget, authority');
  });

  it('treats low-confidence signals as unknown', () => {
    const r = computeLeadScore({ ...allHigh, budget: sig('high', 0.2) });
    expect(r.total).toBe(80);
    expect(r.unknownDimensions).toEqual(['budget']);
  });

  it('separates purchase intent from the total', () => {
    const r = computeLeadScore({ ...allHigh, intent: sig('low'), urgency: sig('none') });
    expect(r.intentScore).toBeCloseTo(20.8, 1); // (25/3) / 40 * 100
  });

  it('classifies at the configured boundaries', () => {
    const cold = computeLeadScore({
      need: sig('medium'),
      intent: sig('none'),
      budget: sig('unknown', 0),
      urgency: sig('none'),
      authority: sig('unknown', 0),
    });
    expect(cold.total).toBeCloseTo(16.7, 1);
    expect(cold.temperature).toBe('COLD');
  });

  it('honours custom thresholds', () => {
    const cfg = { ...DEFAULT_SCORING_CONFIG, thresholds: { hot: 60, warm: 40, normal: 20 } };
    const r = computeLeadScore({ ...allHigh, budget: sig('unknown', 0), authority: sig('unknown', 0) }, cfg);
    expect(r.temperature).toBe('HOT');
  });
});

describe('validateScoringConfig', () => {
  it('rejects weights that do not add up to 100', () => {
    expect(() =>
      validateScoringConfig({ ...DEFAULT_SCORING_CONFIG, weights: { ...DEFAULT_SCORING_CONFIG.weights, need: 30 } }),
    ).toThrow(/add up to 100/);
  });

  it('rejects inverted thresholds', () => {
    expect(() =>
      validateScoringConfig({ ...DEFAULT_SCORING_CONFIG, thresholds: { hot: 50, warm: 60, normal: 35 } }),
    ).toThrow(/Thresholds/);
  });
});
