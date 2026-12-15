import { describe, expect, it } from 'vitest';
import { COMPETITOR_TYPES as T, competitorType, EXCLUDED_CHAINS, excludedBusiness, EXPANSION_WORDING, withoutCompetitorSearches } from './competitors';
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

  it('rules out chain branches by name or domain, not look-alikes', () => {
    const x = (n: string, d: string | null = null) => excludedBusiness(n, d, EXCLUDED_CHAINS);
    for (const n of ['V-Mart - Indore-Sapna Sangeeta', 'DMart - MR5, Indore', 'Toni&Guy Indore', 'Reliance SMART Bazaar']) expect(x(n)).toBeTruthy();
    expect(x('Fresh Signature', 'relianceretail.com')).toBeTruthy();
    for (const n of ['Mona-J-mart', 'Fairmart Indore', 'Trijal Restaurant', 'Zeptonic Cafe']) expect(x(n, 'a.in')).toBeNull();
  });

  it('tells growth from opening hours', () => {
    for (const s of ['Opening Hours Monday', '### Current Openings', 'Expanding Experiences', 'the recent opening of bkry', 'The opening act']) expect(EXPANSION_WORDING.test(s)).toBe(false);
    for (const s of ['Opening January 2026', 'Brunch on the beach is coming soon', 'we are expanding to Dubai', 'Opening soon in Vijay Nagar']) expect(EXPANSION_WORDING.test(s)).toBe(true);
  });

  it('no default agent searches for a competitor', () => {
    for (const a of DEFAULT_SALES_AGENTS) {
      const all = [...a.industries, ...a.searchQueries];
      expect(withoutCompetitorSearches(all, (x) => x, T)).toEqual(all);
    }
  });
});
