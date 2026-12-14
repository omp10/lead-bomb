import { describe, expect, it } from 'vitest';
import { inSendWindow } from './outreach';
import { isFreeMailbox, isInternational, marketCode, marketFor, sendWindowFor } from './markets';

const policy = { timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5], startHour: 10, endHour: 18 };

describe('markets', () => {
  it('resolves names, aliases and codes', () => {
    expect(marketCode('United Arab Emirates')).toBe('AE');
    expect(marketCode('UAE')).toBe('AE');
    expect(marketCode('ae')).toBe('AE');
    expect(marketCode('United Kingdom')).toBe('GB');
    expect(marketCode('Atlantis')).toBeUndefined();
    expect(marketFor('India')?.currency).toBe('INR');
  });

  it('treats India and unknown countries as home', () => {
    expect(isInternational('India')).toBe(false);
    expect(isInternational(null)).toBe(false);
    expect(isInternational('Atlantis')).toBe(false);
    expect(isInternational('United Arab Emirates')).toBe(true);
  });

  it('keeps the policy at home and moves it to local time abroad', () => {
    expect(sendWindowFor(policy, 'India')).toEqual(policy);
    expect(sendWindowFor(policy, 'United Arab Emirates')).toEqual({ ...policy, timezone: 'Asia/Dubai', days: [1, 2, 3, 4, 5] });
    expect(sendWindowFor(policy, 'Saudi Arabia').days).toEqual([7, 1, 2, 3, 4]);
    expect(sendWindowFor(policy, 'United States', 'America/Los_Angeles').timezone).toBe('America/Los_Angeles');
    expect(sendWindowFor(policy, 'United States', 'Not/AZone').timezone).toBe('America/New_York');
  });

  it('sends to Dubai in Dubai business hours', () => {
    const w = sendWindowFor(policy, 'UAE');
    // 08:00 UTC on Monday 14 Dec 2026 = 12:00 in Dubai (open) and 13:30 in India.
    expect(inSendWindow(w, new Date('2026-12-14T08:00:00Z'))).toBe(true);
    // 13:00 UTC = 17:00 Dubai (open) but 14:30 UTC = 18:30 Dubai (closed).
    expect(inSendWindow(w, new Date('2026-12-14T14:30:00Z'))).toBe(false);
    // Saturday is a weekend in the UAE.
    expect(inSendWindow(w, new Date('2026-12-19T08:00:00Z'))).toBe(false);
  });

  it('spots free personal mailboxes', () => {
    expect(isFreeMailbox('owner@gmail.com')).toBe(true);
    expect(isFreeMailbox('sales@restaurant.ae')).toBe(false);
    expect(isFreeMailbox(null)).toBe(false);
  });
});

describe('countrySpellings', () => {
  it('covers names, codes and aliases', async () => {
    const { countrySpellings } = await import('./markets');
    const s = countrySpellings('AE');
    expect(s).toEqual(expect.arrayContaining(['United Arab Emirates', 'AE', 'ae', 'uae', 'UAE', 'dubai']));
    expect(countrySpellings('ZZ')).toEqual(['ZZ']);
  });
});

describe('marketSwitchFor', () => {
  it('reads the switch, treating unknown countries as home and missing ones as off', async () => {
    const { marketSwitchFor } = await import('./markets');
    const cfg = { markets: { IN: { enabled: true, dailyNewLeads: 100, dailyFirstEmails: 30 }, AE: { enabled: true, dailyNewLeads: 20, dailyFirstEmails: 10 } } };
    expect(marketSwitchFor(cfg, 'United Arab Emirates')).toMatchObject({ code: 'AE', enabled: true, dailyFirstEmails: 10 });
    expect(marketSwitchFor(cfg, null)).toMatchObject({ code: 'IN', enabled: true });
    expect(marketSwitchFor(cfg, 'Atlantis')).toMatchObject({ code: 'IN', enabled: true });
    expect(marketSwitchFor(cfg, 'United States')).toMatchObject({ code: 'US', enabled: false });
  });

  it('gives every market a tier and a note', async () => {
    const { MARKETS } = await import('./markets');
    for (const m of Object.values(MARKETS)) {
      expect(m.tier).toBeTruthy();
      expect(m.note.length).toBeGreaterThan(10);
    }
  });
});
