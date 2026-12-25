import { createHmac, timingSafeEqual } from 'node:crypto';
import { ChannelError, type TemplateOptions, type WhatsAppChannel, type WhatsAppMedia } from './types';

/** Meta answers these with HTTP 400, but the same request works a little later. */
const TRY_LATER = new Set([4, 80007, 130429, 131056, 131057]);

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
      throw new ChannelError(`WhatsApp ${res.status}: ${json.error?.message ?? 'no message id'}`, res.status === 429 || res.status >= 500 || TRY_LATER.has(json.error?.code ?? 0), String(json.error?.code ?? res.status));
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

  sendTemplate(toE164: string, name: string, language: string, bodyParams: string[], opts: TemplateOptions = {}) {
    return this.post({
      messaging_product: 'whatsapp',
      to: toE164.replace(/^\+/, ''),
      type: 'template',
      template: { name, language: { code: language }, components: bodyParams.length ? [{ type: 'body', parameters: bodyParams.map((text, i) => ({ type: 'text', ...(opts.names?.[i] ? { parameter_name: opts.names[i] } : {}), text })) }] : [] },
    });
  }
}

/** A template as the provider describes it. */
export interface ProviderTemplate {
  name: string;
  language: string;
  category: string;
  status: string;
  body: string;
  namedBlanks: boolean;
  buttons: string[];
  quality: string | null;
  /** Why we cannot send it, or null */
  unusable: string | null;
}

/** All templates of the WhatsApp Business Account. */
export async function listMetaTemplates(cfg: { businessAccountId: string; accessToken: string; graphVersion: string }, fetchImpl: typeof fetch = fetch): Promise<ProviderTemplate[]> {
  const out: ProviderTemplate[] = [];
  let after = '';
  for (let page = 0; page < 20; page++) {
    const q = new URLSearchParams({ fields: 'name,language,category,status,components,quality_score,parameter_format', limit: '100', ...(after ? { after } : {}) });
    const res = await fetchImpl(`https://graph.facebook.com/${cfg.graphVersion}/${cfg.businessAccountId}/message_templates?${q}`, { headers: { authorization: `Bearer ${cfg.accessToken}` }, signal: AbortSignal.timeout(20_000) });
    const json = (await res.json().catch(() => ({}))) as { data?: MetaTemplate[]; paging?: { next?: string; cursors?: { after?: string } }; error?: { message?: string; code?: number } };
    if (!res.ok) throw new ChannelError(`WhatsApp ${res.status}: ${json.error?.message ?? 'templates could not be read'}`, res.status >= 500, String(json.error?.code ?? res.status));
    for (const t of json.data ?? []) {
      const part = (type: string) => t.components?.find((c) => c.type?.toUpperCase() === type);
      const header = part('HEADER');
      const buttons = part('BUTTONS')?.buttons ?? [];
      const unusable = header && header.format !== 'TEXT' ? 'Has a picture, video or file at the top' : /\{\{/.test(header?.text ?? '') ? 'Has a blank in the header' : buttons.some((b) => /\{\{/.test(b.url ?? '')) ? 'Has a blank in a button link' : buttons.some((b) => b.type === 'COPY_CODE' || b.type === 'OTP') ? 'Has a code button' : null;
      out.push({ name: t.name, language: t.language, category: t.category, status: t.status, body: part('BODY')?.text ?? '', namedBlanks: t.parameter_format === 'NAMED', buttons: buttons.map((b) => b.text ?? '').filter(Boolean), quality: t.quality_score?.score ?? null, unusable });
    }
    after = json.paging?.cursors?.after ?? '';
    if (!json.paging?.next || !after) break;
  }
  return out;
}
interface MetaTemplate {
  name: string;
  language: string;
  category: string;
  status: string;
  parameter_format?: string;
  quality_score?: { score?: string };
  components?: { type?: string; format?: string; text?: string; buttons?: { type?: string; text?: string; url?: string }[] }[];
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
  errorCode?: string | null;
  /** Every id that may name our message (WATI) */
  ids?: string[];
}
/** The person used WhatsApp's own "stop marketing messages" control. */
export interface WhatsAppPreference {
  kind: 'preference';
  fromE164: string;
  stop: boolean;
  timestamp: Date;
}
export type WhatsAppEvent = WhatsAppInbound | WhatsAppStatus | WhatsAppPreference;

/** Flattens a Cloud API webhook payload into messages, delivery statuses and stop requests. */
export function parseWhatsAppWebhook(payload: unknown): WhatsAppEvent[] {
  const out: WhatsAppEvent[] = [];
  const p = payload as { entry?: { changes?: { value?: Record<string, unknown> }[] }[] };
  for (const entry of p.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = (change.value ?? {}) as {
        contacts?: { wa_id: string; profile?: { name?: string } }[];
        messages?: { id: string; from: string; timestamp: string; type: string; text?: { body?: string }; button?: { text?: string }; interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } } }[];
        statuses?: { id: string; status: string; recipient_id: string; timestamp: string; errors?: { code?: number; title?: string; message?: string }[] }[];
        user_preferences?: { wa_id?: string; category?: string; value?: string; timestamp?: number | string }[];
      };
      const names = new Map((v.contacts ?? []).map((c) => [c.wa_id, c.profile?.name ?? null]));
      for (const m of v.messages ?? []) {
        if (!m.from) continue; // a person with a username and no number: we have nobody to match
        const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? `[${m.type} message]`;
        out.push({ kind: 'message', id: m.id, fromE164: `+${m.from}`, profileName: names.get(m.from) ?? null, timestamp: new Date(Number(m.timestamp) * 1000), type: m.type, text });
      }
      for (const s of v.statuses ?? []) {
        out.push({ kind: 'status', id: s.id, status: s.status, recipientE164: `+${s.recipient_id}`, timestamp: new Date(Number(s.timestamp) * 1000), error: s.errors?.[0]?.message ?? s.errors?.[0]?.title ?? null, errorCode: s.errors?.[0]?.code ? String(s.errors[0].code) : null });
      }
      for (const u of v.user_preferences ?? []) {
        if (u.wa_id && u.category === 'marketing_messages') out.push({ kind: 'preference', fromE164: `+${u.wa_id}`, stop: u.value === 'stop', timestamp: new Date(Number(u.timestamp) * 1000) });
      }
    }
  }
  return out;
}
