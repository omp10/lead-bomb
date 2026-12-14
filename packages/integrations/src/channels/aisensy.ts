import { ChannelError, type WhatsAppChannel } from './types';

/**
 * AiSensy (WhatsApp Business Solution Provider), through its documented API Campaign
 * endpoint: POST https://backend.aisensy.com/campaign/t1/api/v2 with the key in the body.
 * Source: https://wiki.aisensy.com/en/articles/11501889-api-reference-docs
 *
 * Only approved template messages can be sent this way. AiSensy does not publish an API
 * for free-form (24-hour window) replies or for inbound-message webhooks, so sendText
 * refuses clearly instead of guessing at an undocumented endpoint.
 */
export const AISENSY_CAMPAIGN_URL = 'https://backend.aisensy.com/campaign/t1/api/v2';
export const AISENSY_SESSION_UNSUPPORTED = 'AISENSY_SESSION_UNSUPPORTED';

export class AiSensyChannel implements WhatsAppChannel {
  readonly isMock = false;
  /** AI replies inside the 24-hour window need a free-form endpoint AiSensy has not documented. */
  readonly supportsFreeForm = false;

  constructor(
    private readonly cfg: { apiKey: string },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async sendText(): Promise<{ externalId: string; isMock: boolean }> {
    throw new ChannelError(
      'AiSensy can only send approved templates through its public API. Free-form AI replies need AiSensy\'s Direct API (ask AiSensy support for its docs) or switch WhatsApp to Meta in Settings → Integrations.',
      false,
      AISENSY_SESSION_UNSUPPORTED,
    );
  }

  /**
   * `name` is the AiSensy API campaign name (the campaign must be Live and its template
   * approved). AiSensy takes the language from the template, so `language` is unused.
   * The first body parameter doubles as the contact name AiSensy stores (`userName`).
   */
  async sendTemplate(toE164: string, name: string, _language: string, bodyParams: string[]): Promise<{ externalId: string; isMock: boolean }> {
    const destination = toE164.startsWith('+') ? toE164 : `+${toE164}`;
    const res = await this.fetchImpl(AISENSY_CAMPAIGN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        apiKey: this.cfg.apiKey,
        campaignName: name,
        destination,
        userName: (bodyParams[0] || 'Customer').slice(0, 256),
        templateParams: bodyParams,
        source: 'appzeto-ai',
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json().catch(() => ({}))) as { success?: string | boolean; submitted_message_id?: string; message?: string; errorMessage?: string; errorCode?: number };
    const ok = res.ok && (json.success === true || json.success === 'true') && json.submitted_message_id;
    if (!ok) {
      const detail = json.errorMessage ?? json.message ?? 'no message id';
      // AiSensy documents 500 as safe to retry; everything else (bad key, campaign not live, opted out, no credits) needs a person.
      throw new ChannelError(`AiSensy ${res.status}: ${detail}`, res.status === 429 || res.status >= 500, String(json.errorCode ?? res.status));
    }
    // 200 means queued at AiSensy, not delivered by WhatsApp.
    return { externalId: json.submitted_message_id!, isMock: false };
  }
}
