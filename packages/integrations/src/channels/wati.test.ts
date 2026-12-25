import { describe, expect, it, vi } from 'vitest';
import { parseWatiWebhook, WatiChannel } from './wati';

const make = (status: number, body: unknown) => {
  const f = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  return { f, ch: new WatiChannel({ baseUrl: 'https://live-mt-server.wati.io', token: 't' }, f as unknown as typeof fetch) };
};
const sent = (f: ReturnType<typeof vi.fn>) => {
  const [url, init] = f.mock.calls[0] as [string, RequestInit];
  return { url, body: init.body ? JSON.parse(init.body as string) : null, headers: init.headers as Record<string, string> };
};

describe('WatiChannel', () => {
  it('sends a template with our id and named blanks', async () => {
    const { f, ch } = make(200, { success: true, error: null, recipients: [{ local_message_id: 'm1', errors: [] }] });
    expect(await ch.sendTemplate('+919812345678', 'intro', 'en', ['Asha', 'Taxi'], { names: ['name', 'product'], messageId: 'm1' })).toEqual({ externalId: 'm1', isMock: false });
    const r = sent(f);
    expect(r.url).toBe('https://live-mt-server.wati.io/api/ext/v3/messageTemplates/send');
    expect(r.headers.authorization).toBe('Bearer t');
    expect(r.body.recipients).toEqual([{ phone_number: '919812345678', local_message_id: 'm1', custom_params: [{ name: 'name', value: 'Asha' }, { name: 'product', value: 'Taxi' }] }]);
  });
  it('does not trust a 200 that carries an error or leaves the person out', async () => {
    await expect(make(200, { success: true, recipients: [{ local_message_id: 'm1', errors: ['Broadcast is not allowed for this contact.'] }] }).ch.sendTemplate('+91981', 'x', 'en', [], { messageId: 'm1' })).rejects.toMatchObject({ retryable: false, message: expect.stringContaining('not allowed') });
    await expect(make(200, { success: true, recipients: [] }).ch.sendTemplate('+91981', 'x', 'en', [], { messageId: 'm1' })).rejects.toMatchObject({ retryable: false });
    await expect(make(200, { success: false, error: 'bad' }).ch.sendTemplate('+91981', 'x', 'en', [], { messageId: 'm1' })).rejects.toMatchObject({ retryable: false });
  });
  it('sends chat text, and retries only when WATI is busy or down', async () => {
    const { f, ch } = make(200, { message: { id: 'w9', status: 'SENT' } });
    expect((await ch.sendText('+919812345678', 'hi')).externalId).toBe('w9');
    expect(sent(f).body).toEqual({ target: '919812345678', text: 'hi' });
    await expect(make(429, {}).ch.sendText('+91981', 'hi')).rejects.toMatchObject({ retryable: true });
    await expect(make(400, { code: 'X', message: 'expired session' }).ch.sendText('+91981', 'hi')).rejects.toMatchObject({ retryable: false });
  });
});

describe('parseWatiWebhook', () => {
  it('reads an incoming message', () => {
    expect(parseWatiWebhook({ eventType: 'message', id: 'a', whatsappMessageId: 'wamid.1', owner: false, waId: '919812345678', senderName: 'Asha', text: 'Haan batao', type: 'text', timestamp: '1766000000' })).toEqual([
      { kind: 'message', id: 'wamid.1', fromE164: '+919812345678', profileName: 'Asha', timestamp: new Date(1766000000_000), type: 'text', text: 'Haan batao' },
    ]);
  });
  it('ignores our own messages, unknown events and junk', () => {
    expect(parseWatiWebhook({ eventType: 'message', id: 'a', owner: true, waId: '91981', text: 'x' })).toEqual([]);
    expect(parseWatiWebhook({ eventType: 'paymentCaptured', id: 'a' })).toEqual([]);
    expect(parseWatiWebhook(null)).toEqual([]);
  });
  it('reads delivery with every id that may name our message', () => {
    expect(parseWatiWebhook({ eventType: 'sentMessageREAD_v2', localMessageId: 'm1', id: 'b', whatsappMessageId: 'wamid.2', timestamp: '1766000000' })[0]).toMatchObject({ kind: 'status', status: 'read', ids: ['m1', 'wamid.2', 'b'] });
    expect(parseWatiWebhook({ eventType: 'templateMessageFailed', localMessageId: 'm1', failedCode: '131026', failedDetail: 'Message undeliverable' })[0]).toMatchObject({ status: 'failed', errorCode: '131026', error: 'Message undeliverable' });
  });
});
