import { createHmac, timingSafeEqual } from 'node:crypto';
import { ChannelError, type WhatsAppChannel, type WhatsAppMedia } from './types';

/** Meta WhatsApp Cloud API. */
export class WhatsAppCloudChannel implements WhatsAppChannel {
  readonly isMock = false;

  constructor(private readonly cfg: { phoneNumberId: string; accessToken: string; graphVersion: string }) {}

  private async post(body: unknown): Promise<{ externalId: string; isMock: boolean }> {
    const res = await fetch(`https://graph.facebook.com/${this.cfg.graphVersion}/${this.cfg.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.cfg.accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string; code?: number } };
    if (!res.ok || !json.messages?.[0]) {
      throw new ChannelError(`WhatsApp ${res.status}: ${json.error?.message ?? 'no message id'}`, res.status === 429 || res.status >= 500, String(json.error?.code ?? res.status));
    }
    return { externalId: json.messages[0].id, isMock: false };
  }

  sendText(toE164: string, body: string) {
    return this.post({ messaging_product: 'whatsapp', recipient_type: 'individual', to: toE164.replace(/^\+/, ''), type: 'text', text: { body, preview_url: false } });
  }

  sendMedia(toE164: string, m: WhatsAppMedia) {
    const media = m.type === 'video' ? { video: { link: m.link, caption: m.caption } } : { document: { link: m.link, caption: m.caption, filename: m.filename } };
    return this.post({ messaging_product: 'whatsapp', recipient_type: 'individual', to: toE164.replace(/^\+/, ''), type: m.type, ...media });
  }

  sendTemplate(toE164: string, name: string, language: string, bodyParams: string[]) {
    return this.post({
      messaging_product: 'whatsapp',
      to: toE164.replace(/^\+/, ''),
      type: 'template',
      template: { name, language: { code: language }, components: bodyParams.length ? [{ type: 'body', parameters: bodyParams.map((text) => ({ type: 'text', text })) }] : [] },
    });
  }
}

/** Verifies Meta's X-Hub-Signature-256 over the exact raw request body. */
export function verifyMetaSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header?.startsWith('sha256=')) return false;
  const expected = Buffer.from(createHmac('sha256', appSecret).update(rawBody).digest('hex'));
  const given = Buffer.from(header.slice(7));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface WhatsAppInbound {
  kind: 'message';
  id: string;
  fromE164: string;
  profileName: string | null;
  timestamp: Date;
  type: string;
  text: string;
}
export interface WhatsAppStatus {
  kind: 'status';
  id: string;
  status: 'sent' | 'delivered' | 'read' | 'failed' | string;
  recipientE164: string;
  timestamp: Date;
  error: string | null;
}

/** Flattens a Cloud API webhook payload into messages and delivery statuses. */
export function parseWhatsAppWebhook(payload: unknown): (WhatsAppInbound | WhatsAppStatus)[] {
  const out: (WhatsAppInbound | WhatsAppStatus)[] = [];
  const p = payload as { entry?: { changes?: { value?: Record<string, unknown> }[] }[] };
  for (const entry of p.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = (change.value ?? {}) as {
        contacts?: { wa_id: string; profile?: { name?: string } }[];
        messages?: { id: string; from: string; timestamp: string; type: string; text?: { body?: string }; button?: { text?: string }; interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } } }[];
        statuses?: { id: string; status: string; recipient_id: string; timestamp: string; errors?: { title?: string; message?: string }[] }[];
      };
      const names = new Map((v.contacts ?? []).map((c) => [c.wa_id, c.profile?.name ?? null]));
      for (const m of v.messages ?? []) {
        const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? `[${m.type} message]`;
        out.push({ kind: 'message', id: m.id, fromE164: `+${m.from}`, profileName: names.get(m.from) ?? null, timestamp: new Date(Number(m.timestamp) * 1000), type: m.type, text });
      }
      for (const s of v.statuses ?? []) {
        out.push({ kind: 'status', id: s.id, status: s.status, recipientE164: `+${s.recipient_id}`, timestamp: new Date(Number(s.timestamp) * 1000), error: s.errors?.[0]?.message ?? s.errors?.[0]?.title ?? null });
      }
    }
  }
  return out;
}
