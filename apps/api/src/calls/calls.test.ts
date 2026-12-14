import { describe, expect, it } from 'vitest';
import { toE164 } from './calls.module';

describe('toE164', () => {
  it('turns Google Places international numbers into E.164', () => {
    expect(toE164('+91 70171 76599')).toBe('+917017176599');
    expect(toE164('+971 4 123 4567')).toBe('+97141234567');
    expect(toE164('00971 50 123 4567')).toBe('+971501234567');
  });
  it('rejects numbers without a country code or too short', () => {
    expect(toE164('070171 76599')).toBeNull();
    expect(toE164('+91 123')).toBeNull();
    expect(toE164(null)).toBeNull();
  });
});
