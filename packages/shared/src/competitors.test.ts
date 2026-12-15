import { describe, expect, it } from 'vitest';
import { COMPETITOR_TYPES as T, competitorType, withoutCompetitorSearches } from './competitors';
import { DEFAULT_SALES_AGENTS } from './sales-agents';

describe('competitors', () => {
  it.each([
    'Immersive Infotech',
    'Young Decade IT Software Solution',
    'GraffersID - IT Staff Augmentation Company',
    'FictionStar - web designing & development company in Indore',
    'Think Debug software development company in Indore delivering custom software',
    'Impetus Technologies is a global software-led Data and AI services company',
    'Canopus Infosystems Private Limited',
  ])('recognises %s', (s) => expect(competitorType(s, T)).toBeTruthy());

  it.each(['Kesari Cabs Indore', 'Visit services at our salon', 'We book it. Services include hair and spa', 'Accounting software conversion', 'Adited House Coworking space', 'Fit Solutions Gym', 'Agro Technologies', 'Seoul Company Restaurant', '', null])(
    'leaves %s alone',
    (s) => expect(competitorType(s, T)).toBeNull(),
  );

  it('does nothing for a company without a list', () => expect(competitorType('IT company', [])).toBeNull());

  it('no default agent searches for a competitor', () => {
    for (const a of DEFAULT_SALES_AGENTS) {
      const all = [...a.industries, ...a.searchQueries];
      expect(withoutCompetitorSearches(all, (x) => x, T)).toEqual(all);
    }
  });
});
