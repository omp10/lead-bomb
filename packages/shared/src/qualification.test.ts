import { describe, expect, it } from 'vitest';
import { becameWarmer, campaignQualificationRulesSchema, decideStage, effectiveSignals, scoringConfigVersion, UNKNOWN_SIGNALS } from './qualification';
import { computeLeadScore, DEFAULT_SCORING_CONFIG, type Signals } from './scoring';
import { parseSetting } from './settings';

const rules = { minTemperature: 'NORMAL' as const, minFitScore: 50 };

describe('decideStage', () => {
  it('qualifies when temperature and fit meet the rules', () => {
    expect(decideStage('RESEARCHING', 'WARM', 67, rules)).toBe('QUALIFIED');
  });
  it('does not qualify a hot lead with no product fit', () => {
    expect(decideStage('RESEARCHING', 'HOT', 33, rules)).toBe('UNQUALIFIED');
    expect(decideStage('RESEARCHING', 'HOT', null, rules)).toBe('UNQUALIFIED');
  });
  it('can move back from QUALIFIED to UNQUALIFIED before contact', () => {
    expect(decideStage('QUALIFIED', 'COLD', 100, rules)).toBe('UNQUALIFIED');
  });
  it('returns null when nothing changes', () => {
    expect(decideStage('QUALIFIED', 'HOT', 100, rules)).toBeNull();
  });
  it('never touches contacted, won/lost or human-disqualified leads', () => {
    for (const s of ['CONTACTED', 'ENGAGED', 'MEETING_BOOKED', 'CONVERTED', 'LOST', 'DISQUALIFIED'] as const) {
      expect(decideStage(s, 'COLD', 0, rules)).toBeNull();
    }
  });
});

describe('effectiveSignals', () => {
  const ai: Signals = { ...UNKNOWN_SIGNALS, intent: { level: 'high', confidence: 0.9, evidence: ['hiring app developer'] } };
  it('human overrides win and are fully confident', () => {
    const s = effectiveSignals(ai, { budget: { level: 'medium', note: 'Owner said ~₹5L on call', byUserId: 'u1', byName: 'Asha', at: '2026-12-12' } });
    expect(s.budget).toEqual({ level: 'medium', confidence: 1, evidence: ['Set by Asha: Owner said ~₹5L on call'] });
    expect(s.intent.level).toBe('high');
  });
  it('a human can mark an AI signal unknown, which removes its points', () => {
    const s = effectiveSignals(ai, { intent: { level: 'unknown', note: 'Post was old', byUserId: 'u1', byName: 'Asha', at: '' } });
    expect(computeLeadScore(s).total).toBe(0);
  });
});

describe('becameWarmer', () => {
  it('detects first arrival at a hotter temperature only', () => {
    expect(becameWarmer('WARM', 'HOT')).toBe(true);
    expect(becameWarmer(null, 'HOT')).toBe(true);
    expect(becameWarmer('HOT', 'HOT')).toBe(false);
    expect(becameWarmer('HOT', 'WARM')).toBe(false);
  });
});

describe('scoring settings', () => {
  it('rejects weights that do not add up to 100', () => {
    expect(() => parseSetting('scoring.config', { ...DEFAULT_SCORING_CONFIG, weights: { ...DEFAULT_SCORING_CONFIG.weights, need: 50 } })).toThrow(/add up to 100/);
  });
  it('config version changes when weights change', () => {
    const changed = { ...DEFAULT_SCORING_CONFIG, weights: { need: 30, intent: 20, budget: 20, urgency: 15, authority: 15 } };
    expect(scoringConfigVersion(DEFAULT_SCORING_CONFIG)).not.toBe(scoringConfigVersion(changed));
  });
  it('campaign rules are optional and validated', () => {
    expect(campaignQualificationRulesSchema.safeParse({ minFitScore: 70 }).success).toBe(true);
    expect(campaignQualificationRulesSchema.safeParse({ minTemperature: 'LUKEWARM' }).success).toBe(false);
  });
});
