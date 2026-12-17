import { describe, expect, it } from 'vitest';
import { phoneList } from './phones';

describe('phoneList', () => {
  it('lists each number once and keeps the name', () => {
    expect(phoneList([{ name: null, phone: '+91 98765 43210' }, { name: 'Asha', phone: '098765 43210' }, { name: 'Ravi', phone: '+919812345678' }])).toEqual([
      { name: 'Asha', number: '+919876543210', label: '+91 98765 43210' },
      { name: 'Ravi', number: '+919812345678', label: '+919812345678' },
    ]);
  });
  it('skips missing and broken numbers', () => {
    expect(phoneList([{ name: null, phone: null }, { name: null, phone: '12' }])).toEqual([]);
  });
});
