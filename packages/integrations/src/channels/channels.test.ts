import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MockEmailChannel } from './mock';
import { buildMime } from './types';
import { parseWhatsAppWebhook, verifyMetaSignature } from './whatsapp';

const base = {
  to: 'priya@shop.in',
  toName: 'Priya',
  fromName: 'Appzeto Team',
  subject: 'Idea for Spice Route',
  text: 'Hello',
  html: '<p>Hello</p>',
  listUnsubscribeUrl: 'https://api.appzeto.com/api/v1/u/tok',
  idempotencyKey: 'first-lead1-contact1',
};

describe('buildMime', () => {
  it('adds one-click unsubscribe headers and a stable Message-ID', () => {
    const { raw, messageId } = buildMime(base, 'sales@appzeto.com', 'appzeto.com');
    expect(messageId).toBe('<first-lead1-contact1@appzeto.com>');
    expect(raw).toContain('List-Unsubscribe: <https://api.appzeto.com/api/v1/u/tok>');
    expect(raw).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
    expect(raw).toContain('From: Appzeto Team <sales@appzeto.com>');
  });
  it('cannot be used for header injection', () => {
    const { raw } = buildMime({ ...base, subject: 'Hi\r\nBcc: victim@x.com', toName: 'P\nBcc: y@z' }, 'sales@appzeto.com', 'appzeto.com');
    const headerBlock = raw.split('\r\n\r\n')[0]!;
    expect(headerBlock).not.toMatch(/^Bcc:/im);
  });
  it('encodes non-ASCII subjects and threads replies', () => {
    const { raw } = buildMime({ ...base, subject: 'नमस्ते', inReplyTo: '<abc@mail.gmail.com>' }, 'sales@appzeto.com', 'appzeto.com');
    expect(raw).toMatch(/Subject: =\?UTF-8\?B\?/);
    expect(raw).toContain('In-Reply-To: <abc@mail.gmail.com>');
    expect(raw).toContain('References: <abc@mail.gmail.com>');
  });
});

describe('MockEmailChannel', () => {
  it('is labelled and never delivers', async () => {
    const r = await new MockEmailChannel().send(base);
    expect(r.isMock).toBe(true);
    expect(r.externalId).toMatch(/^mock-/);
  });
});

describe('WhatsApp webhook', () => {
  const secret = 'app-secret';
  const body = Buffer.from(
    JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: '919876543210', profile: { name: 'Ravi' } }],
                messages: [{ id: 'wamid.1', from: '919876543210', timestamp: '1765000000', type: 'text', text: { body: 'Tell me more' } }],
                statuses: [{ id: 'wamid.out', status: 'read', recipient_id: '919876543210', timestamp: '1765000100' }],
              },
            },
          ],
        },
      ],
    }),
  );
  it('verifies X-Hub-Signature-256 over the raw body', () => {
    const sig = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    expect(verifyMetaSignature(body, sig, secret)).toBe(true);
    expect(verifyMetaSignature(Buffer.concat([body, Buffer.from(' ')]), sig, secret)).toBe(false);
    expect(verifyMetaSignature(body, sig, 'other')).toBe(false);
    expect(verifyMetaSignature(body, undefined, secret)).toBe(false);
    expect(verifyMetaSignature(body, 'sha256=short', secret)).toBe(false);
  });
  it('parses messages and statuses', () => {
    const items = parseWhatsAppWebhook(JSON.parse(body.toString()));
    expect(items).toEqual([
      expect.objectContaining({ kind: 'message', id: 'wamid.1', fromE164: '+919876543210', profileName: 'Ravi', text: 'Tell me more' }),
      expect.objectContaining({ kind: 'status', id: 'wamid.out', status: 'read' }),
    ]);
    expect(parseWhatsAppWebhook({})).toEqual([]);
  });
});

describe('calendar', () => {
  it('builds valid, stable Google event ids (base32hex, 5–1024 chars)', async () => {
    const { calendarEventId, MockCalendarProvider } = await import('./calendar');
    const id = calendarEventId('meeting-cmxk8abc');
    expect(id).toMatch(/^[a-v0-9]{5,1024}$/);
    expect(calendarEventId('meeting-cmxk8abc')).toBe(id);
    const ev = await new MockCalendarProvider().createEvent({ summary: 's', description: 'd', start: new Date(), end: new Date(), timeZone: 'Asia/Kolkata', attendees: [], idempotencyKey: 'k' });
    expect(ev.isMock).toBe(true);
    expect(ev.meetLink).toMatch(/\.invalid\//);
  });
});
