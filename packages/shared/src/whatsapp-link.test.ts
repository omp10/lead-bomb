import { describe, expect, it } from 'vitest';
import { emailRef, refFromText, whatsappEmailUrl } from './capture';

describe('WhatsApp link in emails', () => {
  it('carries a code that leads back to the conversation', () => {
    const url = whatsappEmailUrl({ whatsappNumber: '+919876543210' }, 'Appzeto', 'cmxr5rdrm001b3nnyxzx427cw')!;
    const text = decodeURIComponent(url.split('text=')[1]!);
    expect('cmxr5rdrm001b3nnyxzx427cw'.endsWith(refFromText(text)!)).toBe(true);
    expect(refFromText(`ok (ref: ${emailRef('abcdefghijkl')})`)).toBe('cdefghijkl');
  });
  it('has no link without a number, and no code in ordinary text', () => {
    expect(whatsappEmailUrl({ whatsappNumber: null }, 'Appzeto', 'x')).toBeNull();
    expect(refFromText('Ref my last mail, price?')).toBeNull();
  });
});
