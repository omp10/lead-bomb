import { describe, expect, it } from 'vitest';
import { DEFAULT_MEETINGS_CONFIG, formatSlot, formatSlotList, generateSlots, isValidTimeZone, type MeetingsConfig, overlaps, renderTitle } from './meetings';

const cfg: MeetingsConfig = { ...DEFAULT_MEETINGS_CONFIG }; // Mon–Fri 11:00–18:00 IST, 30 min, 4h notice, 15 min buffer
const ist = (iso: string) => new Date(`${iso}+05:30`);
const istParts = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

describe('generateSlots', () => {
  const monday9 = ist('2026-12-14T09:00:00');

  it('offers slots only inside working hours, after the notice period, on working days', () => {
    const slots = generateSlots([], cfg, monday9);
    expect(slots).toHaveLength(3);
    for (const s of slots) {
      const label = istParts(s.start);
      expect(label).not.toMatch(/Sat|Sun/);
      const [h, m] = label.split(' ')[1]!.split(':').map(Number);
      expect(h! * 60 + m!).toBeGreaterThanOrEqual(11 * 60);
      expect(h! * 60 + m! + 30).toBeLessThanOrEqual(18 * 60);
      expect(s.start.getTime()).toBeGreaterThanOrEqual(monday9.getTime() + 4 * 3_600_000); // notice period
      expect(s.end.getTime() - s.start.getTime()).toBe(30 * 60_000);
    }
  });

  it('starts on the half hour in IST (not shifted by the +05:30 offset)', () => {
    const [first] = generateSlots([], cfg, monday9);
    expect(istParts(first!.start)).toBe('Mon 13:00');
  });

  it('spreads options over different days', () => {
    const days = new Set(generateSlots([], cfg, monday9).map((s) => istParts(s.start).split(' ')[0]));
    expect(days.size).toBe(3);
  });

  it('avoids busy blocks plus the buffer', () => {
    const busy = [{ start: ist('2026-12-14T13:00:00'), end: ist('2026-12-14T14:00:00') }];
    const [first] = generateSlots(busy, cfg, monday9);
    expect(istParts(first!.start)).toBe('Mon 14:15'); // 14:00 + 15 min buffer
  });

  it('skips the weekend', () => {
    const [first] = generateSlots([], cfg, ist('2026-12-12T12:00:00')); // Saturday
    expect(istParts(first!.start)).toMatch(/^Mon/);
  });

  it('returns nothing when the calendar is full', () => {
    const busy = [{ start: ist('2026-12-01T00:00:00'), end: ist('2027-01-31T00:00:00') }];
    expect(generateSlots(busy, cfg, monday9)).toEqual([]);
  });

  it('never returns overlapping slots', () => {
    const slots = generateSlots([], { ...cfg, preferDifferentDays: false, slotCount: 5 }, monday9);
    for (let i = 1; i < slots.length; i++) expect(overlaps(slots[i - 1]!, slots[i]!)).toBe(false);
  });
});

describe('formatting', () => {
  const slot = { start: ist('2026-12-15T11:00:00'), end: ist('2026-12-15T11:30:00') };
  it('labels slots in the prospect time zone', () => {
    expect(formatSlot(slot, 'Asia/Kolkata')).toBe('Tue 15 Dec, 11:00–11:30 IST');
    expect(formatSlot(slot, 'Asia/Dubai')).toMatch(/09:30–10:00/);
    expect(formatSlotList([slot, slot], 'Asia/Kolkata').split('\n')).toHaveLength(2);
  });
  it('validates time zones and renders titles', () => {
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(renderTitle('Appzeto × {company}: intro call', 'Spice Route')).toBe('Appzeto × Spice Route: intro call');
  });
});
