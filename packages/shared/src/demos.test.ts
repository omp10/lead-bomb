import { describe, expect, it } from 'vitest';
import { briefCompleteness, briefMissing, briefReady, briefText, isLinkPreviewBot, mergeBrief } from './demos';

describe('project brief', () => {
  it('merges new values and lists without duplicates, ignoring empty updates', () => {
    const a = mergeBrief({}, { purpose: 'Taxi app for Indore', features: ['Live tracking', 'UPI payments'], budget: '' });
    const b = mergeBrief(a, { features: ['live tracking', 'Driver wallet'], platforms: ['Android'], purpose: null });
    expect(b.purpose).toBe('Taxi app for Indore');
    expect(b.features).toEqual(['Live tracking', 'UPI payments', 'Driver wallet']);
    expect(b.budget).toBeUndefined();
  });
  it('measures completeness and readiness', () => {
    const b = mergeBrief({}, { purpose: 'Food app', features: ['Ordering'], platforms: ['Android', 'iOS'], budget: '3-5 lakh', deadline: 'March', users: 'Customers in Indore' });
    expect(briefCompleteness(b)).toBe(67);
    expect(briefReady(b)).toBe(true);
    expect(briefReady({ purpose: 'x', platforms: ['a'], budget: 'b', deadline: 'c', users: 'd', decisionMaker: 'e' })).toBe(false);
    expect(briefMissing(b).map((f) => f.key)).toEqual(['integrations', 'references', 'decisionMaker']);
    expect(briefText('Acme', b)).toContain('Budget range: 3-5 lakh');
  });
});

describe('link preview bots', () => {
  it('skips preview fetchers but counts browsers', () => {
    expect(isLinkPreviewBot('WhatsApp/2.23.20.0 A')).toBe(true);
    expect(isLinkPreviewBot('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36')).toBe(false);
    expect(isLinkPreviewBot('Mozilla/5.0 (compatible; GoogleImageProxy)')).toBe(true);
    expect(isLinkPreviewBot(undefined)).toBe(true);
  });
});
