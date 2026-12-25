import { randomUUID } from 'node:crypto';
import { ChannelError, type TemplateOptions, type WhatsAppChannel, type WhatsAppMedia } from './types';
import type { ProviderTemplate, WhatsAppEvent } from './whatsapp';

/**
 * WATI, through its V3 API. Source: https://docs.wati.io/reference (read 2026-12-19).
 * WATI gives no message id for a template, so our own message id travels as local_message_id and
 * comes back in its webhooks. HTTP 200 only means accepted, and can still carry an error.
 */
export class WatiChannel implements WhatsAppChannel {
  readonly isMock = false;

  constructor(
    private readonly cfg: { baseUrl: string; token: string },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Record<string, unknown>> {
    const res = await this.fetchImpl(`${this.cfg.baseUrl}/api/ext/v3/${path}`, {
      method,
      headers: { authorization: `Bearer ${this.cfg.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new ChannelError(`WATI ${res.status}: ${String(json.message ?? 'request refused').slice(0, 300)}`, res.status === 429 || res.status >= 500, String(json.code ?? res.status));
    return json;
  }

  private static message(json: Record<string, unknown>) {
    const m = json.message as { id?: string; local_message_id?: string; status?: string } | undefined;
    if (!m?.id || /fail/i.test(m.status ?? '')) throw new ChannelError(`WATI did not accept the message${m?.status ? ` (${m.status})` : ''}`, false, 'NOT_ACCEPTED');
    return { externalId: m.id, isMock: false };
  }

  async sendText(toE164: string, body: string) {
    return WatiChannel.message(await this.call('POST', 'conversations/messages/text', { target: digits(toE164), text: body }));
  }

  async sendMedia(toE164: string, m: WhatsAppMedia) {
    return WatiChannel.message(await this.call('POST', 'conversations/messages/fileViaUrl', { target: digits(toE164), file_url: m.link, caption: m.caption }));
  }

  async sendTemplate(toE164: string, name: string, _language: string, params: string[], opts: TemplateOptions = {}) {
    const id = opts.messageId ?? randomUUID();
    const json = await this.call('POST', 'messageTemplates/send', {
      template_name: name,
      broadcast_name: `appzeto-${name}`.slice(0, 100),
      recipients: [{ phone_number: digits(toE164), local_message_id: id, custom_params: params.map((value, i) => ({ name: opts.names?.[i] ?? String(i + 1), value })) }],
    });
    const r = (json.recipients as { local_message_id?: string; errors?: unknown[] }[] | undefined)?.find((x) => x.local_message_id === id);
    const errors = [json.error, ...(r?.errors ?? [])].filter(Boolean).map((e) => (typeof e === 'string' ? e : JSON.stringify(e)));
    if (json.success !== true || !r || errors.length) throw new ChannelError(`WATI: ${errors.join('; ').slice(0, 300) || 'the number was not accepted'}`, false, 'NOT_ACCEPTED');
    return { externalId: id, isMock: false };
  }

  async listTemplates(): Promise<ProviderTemplate[]> {
    const out: ProviderTemplate[] = [];
    for (let page = 1; page <= 20; page++) {
      const json = await this.call('GET', `messageTemplates?page_number=${page}&page_size=100`);
      const rows = (json.templates ?? []) as { name: string; category?: string; status?: string; language_option?: { value?: string; key?: string }; body?: string; header?: unknown; buttons?: unknown; quality?: unknown }[];
      for (const t of rows) {
        const header = t.header as { type?: unknown; typeString?: string } | null | undefined;
        const media = /image|video|document|location/i.test(String(header?.typeString ?? header?.type ?? ''));
        out.push({
          name: t.name,
          language: t.language_option?.value ?? t.language_option?.key ?? 'en',
          category: String(t.category ?? 'UNKNOWN').toUpperCase(),
          status: String(t.status ?? 'UNKNOWN').toUpperCase(),
          body: t.body ?? '',
          namedBlanks: true, // WATI fills every blank by name, numbers included
          buttons: buttonTexts(t.buttons),
          quality: typeof t.quality === 'string' ? t.quality.toUpperCase() : null,
          unusable: media ? 'Has a picture, video or file at the top' : null,
        });
      }
      if (rows.length < 100) break;
    }
    return out;
  }
}

const digits = (p: string) => p.replace(/\D/g, '');

function buttonTexts(b: unknown): string[] {
  if (!Array.isArray(b)) return [];
  return b.map((x) => String((x as { text?: string; parameter?: { text?: string } })?.text ?? (x as { parameter?: { text?: string } })?.parameter?.text ?? '')).filter(Boolean);
}

/** One WATI webhook call. Unknown events and our own outgoing messages give nothing. */
export function parseWatiWebhook(payload: unknown): WhatsAppEvent[] {
  const p = (payload ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof p[k] === 'string' && p[k] ? (p[k] as string) : null);
  const type = str('eventType') ?? '';
  const ids = ['localMessageId', 'whatsappMessageId', 'id'].map(str).filter((x): x is string => Boolean(x));
  const secs = Number(p.timestamp);
  const at = Number.isFinite(secs) && secs > 1e9 ? new Date(secs > 1e12 ? secs : secs * 1000) : new Date(str('created') ?? Date.now());
  const timestamp = Number.isNaN(at.getTime()) ? new Date() : at;

  if (type === 'message') {
    const wa = str('waId')?.replace(/\D/g, '');
    const id = str('whatsappMessageId') ?? str('id');
    if (p.owner === true || !wa || !id) return [];
    const button = (p.buttonReply ?? p.interactiveButtonReply ?? p.listReply) as { text?: string; title?: string } | null;
    const kind = str('type') ?? 'text';
    return [{ kind: 'message', id, fromE164: `+${wa}`, profileName: str('senderName'), timestamp, type: kind, text: str('text') ?? button?.text ?? button?.title ?? `[${kind} message]` }];
  }
  const status = /Failed$/.test(type) ? 'failed' : /^sentMessageDELIVERED/.test(type) ? 'delivered' : /^sentMessageREAD/.test(type) ? 'read' : /^(session|template)MessageSent/.test(type) ? 'sent' : null;
  if (!status || !ids.length) return [];
  return [{ kind: 'status', id: ids[0]!, ids, status, recipientE164: str('waId') ? `+${str('waId')!.replace(/\D/g, '')}` : '', timestamp, error: status === 'failed' ? (str('failedDetail') ?? 'Not delivered') : null, errorCode: str('failedCode') }];
}
