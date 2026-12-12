import { describe, expect, it } from 'vitest';
import {
  checkGuardrails,
  classifyAutomated,
  detectOptOut,
  inSendWindow,
  inWhatsAppServiceWindow,
  nextSendWindowStart,
  signUnsubscribeToken,
  stripQuotedReply,
  verifyUnsubscribeToken,
} from './outreach';

const KEY = Buffer.alloc(32, 7).toString('base64');
const PHRASES = ['unsubscribe', 'stop', 'remove me', 'not interested', "don't contact", 'do not contact'];

describe('unsubscribe tokens', () => {
  it('round-trips and rejects tampering or another key', () => {
    const t = signUnsubscribeToken({ target: 'email:a@b.in', contactId: 'c1' }, KEY);
    expect(verifyUnsubscribeToken(t, KEY)).toEqual({ target: 'email:a@b.in', contactId: 'c1' });
    const [body, sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ t: 'email:victim@x.in', c: null })).toString('base64url');
    expect(verifyUnsubscribeToken(`${forged}.${sig}`, KEY)).toBeNull();
    expect(verifyUnsubscribeToken(`${body}.${sig!.slice(0, -1)}A`, KEY)).toBeNull();
    expect(verifyUnsubscribeToken(t, Buffer.alloc(32, 8).toString('base64'))).toBeNull();
    expect(verifyUnsubscribeToken('garbage', KEY)).toBeNull();
  });
});

describe('opt-out detection', () => {
  it('detects phrases as whole words, including curly apostrophes', () => {
    expect(detectOptOut('Please STOP emailing me', PHRASES)).toBe('stop');
    expect(detectOptOut('Don’t contact us again', PHRASES)).toBe("don't contact");
    expect(detectOptOut('We are not interested, thanks', PHRASES)).toBe('not interested');
  });
  it('does not fire on substrings or on quoted history', () => {
    expect(detectOptOut('Our bus stops near the shop. Tell me more!', PHRASES)).toBeNull();
    expect(detectOptOut('Sounds good, call me tomorrow.\n\nOn Mon, 1 Dec 2026, Appzeto wrote:\n> Unsubscribe: https://x', PHRASES)).toBeNull();
    expect(detectOptOut('Yes please\n> reply stop to opt out', PHRASES)).toBeNull();
  });
});

describe('stripQuotedReply', () => {
  it('keeps only the new text', () => {
    expect(stripQuotedReply('Thanks!\n\n-- \nPriya\nCEO')).toBe('Thanks!');
    expect(stripQuotedReply('Ok\r\nFrom: Appzeto <x@y>\r\nSent: ...')).toBe('Ok');
  });
});

describe('classifyAutomated', () => {
  it('recognises bounces and auto-replies', () => {
    expect(classifyAutomated('mailer-daemon@googlemail.com', 'Delivery Status Notification (Failure)')).toBe('bounce');
    expect(classifyAutomated('a@b.in', 'Out of Office: back Monday')).toBe('auto_reply');
    expect(classifyAutomated('a@b.in', 'Re: idea', { 'Auto-Submitted': 'auto-replied' })).toBe('auto_reply');
    expect(classifyAutomated('a@b.in', 'Re: idea', { 'Auto-Submitted': 'no' })).toBeNull();
  });
});

describe('guardrails', () => {
  const ctx = { approvedText: 'Appzeto Food includes a customer app and admin panel.', maxLength: 500, allowedLinkHosts: ['appzeto.com'] };
  it('passes clean text', () => {
    expect(checkGuardrails('Happy to share how the customer app works. Would a short call help?', ctx)).toEqual([]);
  });
  it('flags unsupported prices, timelines, guarantees, discounts, links and placeholders', () => {
    const rules = checkGuardrails('It costs ₹50,000, ready in 2 weeks, guaranteed results, 20% off! See https://evil.example/x Hi [Name]', ctx).map((v) => v.rule);
    expect(rules).toEqual(expect.arrayContaining(['price', 'timeline', 'guarantee', 'discount', 'link', 'placeholder']));
  });
  it('allows a price that appears in approved material', () => {
    expect(checkGuardrails('Plans start at ₹49,999.', { ...ctx, approvedText: 'Pricing: plans start at ₹49,999 one-time.' })).toEqual([]);
  });
  it('allows appzeto.com links and subdomains', () => {
    expect(checkGuardrails('Details: https://www.appzeto.com/food and https://demo.appzeto.com', ctx)).toEqual([]);
  });
  it('flags empty and over-long text', () => {
    expect(checkGuardrails('  ', ctx)[0]!.rule).toBe('empty');
    expect(checkGuardrails('a'.repeat(501), ctx)[0]!.rule).toBe('length');
  });
});

describe('send window', () => {
  const w = { timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5], startHour: 10, endHour: 18 };
  it('respects local hours and weekdays', () => {
    expect(inSendWindow(w, new Date('2026-12-14T06:00:00Z'))).toBe(true); // Mon 11:30 IST
    expect(inSendWindow(w, new Date('2026-12-14T03:00:00Z'))).toBe(false); // Mon 08:30 IST
    expect(inSendWindow(w, new Date('2026-12-13T06:00:00Z'))).toBe(false); // Sunday
  });
  it('finds the next opening', () => {
    const next = nextSendWindowStart(w, new Date('2026-12-12T13:00:00Z')); // Saturday evening IST
    expect(inSendWindow(w, next)).toBe(true);
    expect(next.toISOString()).toBe('2026-12-14T04:30:00.000Z'); // 10:00 IST Monday, not 10:30
  });
  it('WhatsApp service window is 24h from the last inbound message', () => {
    const now = new Date('2026-12-12T12:00:00Z');
    expect(inWhatsAppServiceWindow(new Date('2026-12-12T00:00:00Z'), now)).toBe(true);
    expect(inWhatsAppServiceWindow(new Date('2026-12-11T11:00:00Z'), now)).toBe(false);
    expect(inWhatsAppServiceWindow(null, now)).toBe(false);
  });
});
