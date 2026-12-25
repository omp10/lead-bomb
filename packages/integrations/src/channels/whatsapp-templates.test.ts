import { describe, expect, it, vi } from 'vitest';
import { listMetaTemplates, parseWhatsAppWebhook, WhatsAppCloudChannel } from './whatsapp';

describe('Meta templates', () => {
  it('reads every page and marks what we cannot send', async () => {
    const pages = [
      { data: [{ name: 'intro', language: 'hi', category: 'MARKETING', status: 'APPROVED', parameter_format: 'NAMED', quality_score: { score: 'GREEN' }, components: [{ type: 'BODY', text: 'Namaste {{name}}' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Stop' }] }] }], paging: { next: 'x', cursors: { after: 'c1' } } },
      { data: [{ name: 'pic', language: 'en', category: 'MARKETING', status: 'PENDING', components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Hi' }] }] },
    ];
    const f = vi.fn(async () => new Response(JSON.stringify(pages.shift())));
    const t = await listMetaTemplates({ businessAccountId: '1', accessToken: 'a', graphVersion: 'v23.0' }, f as unknown as typeof fetch);
    expect(t).toMatchObject([{ name: 'intro', namedBlanks: true, buttons: ['Stop'], quality: 'GREEN', unusable: null }, { name: 'pic', unusable: expect.stringContaining('picture') }]);
    expect(String((f.mock.calls as unknown as [string][])[1]![0])).toContain('after=c1');
  });
  it('names the blanks, and retries when Meta says slow down', async () => {
    const ch = new WhatsAppCloudChannel({ phoneNumberId: '1', accessToken: 'a', graphVersion: 'v23.0' });
    const f = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ messages: [{ id: 'w' }] }))).mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 131056, message: 'pair rate' } }), { status: 400 }));
    await ch.sendTemplate('+9198', 'intro', 'hi', ['Asha'], { names: ['name'] });
    expect(JSON.parse(f.mock.calls[0]![1]!.body as string).template.components[0].parameters).toEqual([{ type: 'text', parameter_name: 'name', text: 'Asha' }]);
    await expect(ch.sendText('+9198', 'x')).rejects.toMatchObject({ retryable: true, code: '131056' });
    f.mockRestore();
  });
});

describe('Meta webhook extras', () => {
  it('reads the error code and the stop-marketing control', () => {
    const wrap = (value: unknown) => ({ entry: [{ changes: [{ value }] }] });
    expect(parseWhatsAppWebhook(wrap({ statuses: [{ id: 'w', status: 'failed', recipient_id: '9198', timestamp: '1766000000', errors: [{ code: 131050, title: 'stopped' }] }] }))[0]).toMatchObject({ kind: 'status', errorCode: '131050' });
    expect(parseWhatsAppWebhook(wrap({ user_preferences: [{ wa_id: '9198', category: 'marketing_messages', value: 'stop', timestamp: 1766000000 }] }))).toEqual([{ kind: 'preference', fromE164: '+9198', stop: true, timestamp: new Date(1766000000_000) }]);
  });
});
