import { describe, expect, it, vi } from 'vitest';
import { AISENSY_CAMPAIGN_URL, AISENSY_SESSION_UNSUPPORTED, AiSensyChannel } from './aisensy';
import { ChannelError } from './types';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('AiSensyChannel', () => {
  it('sends a template through the API Campaign endpoint', async () => {
    const fetchImpl = vi.fn(async () => reply(200, { success: 'true', submitted_message_id: 'abc-123' }));
    const ch = new AiSensyChannel({ apiKey: 'k' }, fetchImpl as unknown as typeof fetch);
    const r = await ch.sendTemplate('+971501234567', 'appzeto_intro', 'en', ['Sara']);
    expect(r).toEqual({ externalId: 'abc-123', isMock: false });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(AISENSY_CAMPAIGN_URL);
    expect(JSON.parse(init.body as string)).toMatchObject({ apiKey: 'k', campaignName: 'appzeto_intro', destination: '+971501234567', userName: 'Sara', templateParams: ['Sara'] });
  });

  it('adds the plus sign and reports errors, retrying only server errors', async () => {
    const notLive = new AiSensyChannel({ apiKey: 'k' }, (async () => reply(406, { message: 'Campaign is Not Live', errorCode: 406 })) as unknown as typeof fetch);
    await expect(notLive.sendTemplate('919800000000', 'x', 'en', [])).rejects.toMatchObject({ retryable: false, message: expect.stringContaining('Campaign is Not Live') });
    const down = new AiSensyChannel({ apiKey: 'k' }, (async () => reply(500, { message: 'Some error ocurred' })) as unknown as typeof fetch);
    await expect(down.sendTemplate('+919800000000', 'x', 'en', [])).rejects.toMatchObject({ retryable: true });
  });

  it('refuses free-form text instead of guessing an endpoint', async () => {
    const ch = new AiSensyChannel({ apiKey: 'k' }, vi.fn() as unknown as typeof fetch);
    await expect(ch.sendText()).rejects.toBeInstanceOf(ChannelError);
    await expect(ch.sendText()).rejects.toMatchObject({ code: AISENSY_SESSION_UNSUPPORTED, retryable: false });
  });
});
