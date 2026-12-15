import { describe, expect, it } from 'vitest';
import { challengersNeeded, demoSegment, sendSlots, windowForSlot } from './ab-tests';
import { deskFor, pickOwner } from './desks';

describe('desks', () => {
  it('sends known foreign countries to the international desk, everything else to India', () => {
    expect([deskFor('UAE'), deskFor('United Kingdom'), deskFor('India'), deskFor(null)]).toEqual(['international', 'international', 'india', 'india']);
  });
  it('gives the next lead to the owner with the fewest open leads', () => {
    expect(pickOwner(['a', 'b', 'c'], new Map([['a', 4], ['b', 1], ['c', 1]]))).toBe('b');
    expect(pickOwner(['a', 'b'], new Map([['a', 1]]))).toBe('b');
    expect(pickOwner([], new Map())).toBeNull();
  });
});

describe('A/B tests', () => {
  it('compares a morning slot with an afternoon slot first', () => {
    expect(sendSlots({ startHour: 10, endHour: 18 })).toEqual(['10-12', '14-16', '12-14', '16-18']);
    expect(sendSlots({ startHour: 10, endHour: 15 })).toEqual(['10-12', '12-14']);
    expect(sendSlots({ startHour: 10, endHour: 11 })).toEqual([]);
  });
  it('never sends outside the allowed window', () => {
    const w = { startHour: 10, endHour: 18, timezone: 'Asia/Kolkata' };
    expect(windowForSlot(w, '14-16')).toEqual({ ...w, startHour: 14, endHour: 16 });
    expect(windowForSlot({ ...w, startHour: 11 }, '10-12')).toBeNull();
    expect(windowForSlot(w, 'x')).toBeNull();
  });
  it('only lets interchangeable demos compete', () => {
    const d = { kind: 'VIDEO', desk: 'ALL', offeringSlugs: ['b', 'a'] };
    expect(demoSegment('food', d)).toBe(demoSegment('food', { ...d, offeringSlugs: ['a', 'b'] }));
    expect(demoSegment('food', d)).not.toBe(demoSegment('food', { ...d, offeringSlugs: ['taxi'] }));
  });
  it('keeps two options running and never retries a loser', () => {
    expect(challengersNeeded(['a', 'b', 'c'], [])).toEqual(['a', 'b']);
    expect(challengersNeeded(['a', 'b', 'c'], [{ value: 'a', status: 'WINNER' }, { value: 'b', status: 'RETIRED' }])).toEqual(['c']);
    expect(challengersNeeded(['a', 'b'], [{ value: 'a', status: 'WINNER' }, { value: 'b', status: 'RETIRED' }])).toEqual([]);
  });
});
