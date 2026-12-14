import { describe, expect, it } from 'vitest';
import { DEFAULT_SALES_AGENTS, parseObjections, playbookBrief, playbookQueries } from './sales-agents';

describe('sales agent playbooks', () => {
  it('has six unique, complete default agents', () => {
    expect(DEFAULT_SALES_AGENTS).toHaveLength(6);
    expect(new Set(DEFAULT_SALES_AGENTS.map((a) => a.key)).size).toBe(6);
    for (const a of DEFAULT_SALES_AGENTS) {
      expect(a.industries.length).toBeGreaterThan(2);
      expect(a.searchQueries.every((q) => q.includes('{city}'))).toBe(true);
      expect(a.qualifyingQuestions.length).toBeGreaterThan(2);
      expect(a.offeringSlugs.length).toBeGreaterThan(0);
      expect(parseObjections(a.objections)).toHaveLength(a.objections.length);
    }
  });
  it('fills search templates per city without duplicates', () => {
    expect(playbookQueries(['restaurants in {city}', 'cloud kitchen {city}'], [{ city: 'Indore' }, { city: 'Bhopal' }])).toEqual([
      'restaurants in Indore', 'restaurants in Bhopal', 'cloud kitchen Indore', 'cloud kitchen Bhopal',
    ]);
    expect(playbookQueries(['bakery {city}'], [{ country: 'United Arab Emirates' }])).toEqual(['bakery United Arab Emirates']);
  });
  it('ignores malformed objection lines and builds a brief', () => {
    expect(parseObjections(['no arrow', 'Too costly => Pays back', ' => empty'])).toEqual([{ objection: 'Too costly', answer: 'Pays back' }]);
    const brief = playbookBrief(DEFAULT_SALES_AGENTS[0]!, ['pitch', 'questions']);
    expect(brief).toContain('Opening angle');
    expect(brief).toContain('Qualifying questions');
    expect(brief).not.toContain('Ideal customer');
  });
});
