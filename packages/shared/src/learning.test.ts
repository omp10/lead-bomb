import { describe, expect, it } from 'vitest';
import { decideWinner, openerSegment, pickVariant, questionKey } from './learning';

describe('questionKey', () => {
  it('groups the same question asked differently', () => {
    expect(questionKey("What's the price??")).toBe(questionKey('what is the price'));
    expect(questionKey('Do you support UPI payments?')).toBe('support upi payments');
  });
});

describe('opener tests', () => {
  it('builds segments', () => {
    expect(openerSegment(' Indore ')).toBe('indore|en');
    expect(openerSegment(null, 'hi')).toBe('any|hi');
  });
  it('waits for enough sends', () => {
    expect(decideWinner({ id: 'a', sent: 29, replies: 20, meetings: 5 }, { id: 'b', sent: 40, replies: 0, meetings: 0 })).toBeNull();
  });
  it('does not call a close race', () => {
    expect(decideWinner({ id: 'a', sent: 40, replies: 5, meetings: 1 }, { id: 'b', sent: 40, replies: 4, meetings: 1 })).toBeNull();
  });
  it('picks a clear winner', () => {
    const r = decideWinner({ id: 'a', sent: 50, replies: 3, meetings: 0 }, { id: 'b', sent: 50, replies: 12, meetings: 2 });
    expect(r?.winner).toBe('b');
    expect(r?.loser).toBe('a');
  });
  it('splits sends fairly', () => {
    expect(pickVariant([{ id: 'a', sent: 5 }, { id: 'b', sent: 3 }])?.id).toBe('b');
    expect(pickVariant([])).toBeNull();
  });
});
