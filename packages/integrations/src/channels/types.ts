export interface OutboundEmail {
  to: string;
  toName?: string | null;
  fromName: string;
  subject: string;
  text: string;
  html: string;
  /** Gmail thread to continue (replies, follow-ups). */
  threadId?: string | null;
  /** RFC Message-ID of the message being answered. */
  inReplyTo?: string | null;
  references?: string[];
  /** One-click unsubscribe (RFC 8058) URL and a mailto fallback. */
  listUnsubscribeUrl: string;
  listUnsubscribeMailto?: string | null;
  /** Our idempotency key; also used to build a stable Message-ID. */
  idempotencyKey: string;
}

export interface SendResult {
  externalId: string;
  threadId: string;
  rfcMessageId: string | null;
  isMock: boolean;
}

export interface InboundEmail {
  externalId: string;
  threadId: string;
  rfcMessageId: string | null;
  references: string[];
  from: string;
  fromName: string | null;
  to: string;
  subject: string;
  text: string;
  receivedAt: Date;
  headers: Record<string, string>;
}

export interface EmailChannel {
  readonly isMock: boolean;
  /** Sending mailbox address. */
  readonly address: string;
  send(m: OutboundEmail): Promise<SendResult>;
}

export interface WhatsAppChannel {
  readonly isMock: boolean;
  sendText(toE164: string, body: string): Promise<{ externalId: string; isMock: boolean }>;
  sendTemplate(toE164: string, name: string, language: string, bodyParams: string[], opts?: TemplateOptions): Promise<{ externalId: string; isMock: boolean }>;
  /** A video or PDF by public link, inside the 24-hour window. Missing when the provider cannot do it. */
  sendMedia?(toE164: string, media: WhatsAppMedia): Promise<{ externalId: string; isMock: boolean }>;
}

export interface TemplateOptions {
  /** Blank names in the order of the values, when the template uses names */
  names?: string[];
  /** Our message id: providers that give no id of their own send it back with delivery events */
  messageId?: string;
}

export interface WhatsAppMedia {
  type: 'video' | 'document';
  link: string;
  filename: string;
  caption: string;
}

export class ChannelError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ChannelError';
  }
}

/** Builds an RFC 5322 message. Header values are encoded; no user text can inject headers. */
export function buildMime(m: OutboundEmail, fromAddress: string, messageIdDomain: string): { raw: string; messageId: string } {
  const enc = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
  const clean = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();
  const addr = (name: string | null | undefined, email: string) => (name ? `${enc(clean(name).replace(/"/g, "'"))} <${clean(email)}>` : `<${clean(email)}>`);
  const messageId = `<${m.idempotencyKey.replace(/[^a-zA-Z0-9.-]/g, '')}@${messageIdDomain}>`;
  const boundary = `b_${m.idempotencyKey.replace(/[^a-zA-Z0-9]/g, '').slice(0, 24)}`;
  const unsub = [`<${m.listUnsubscribeUrl}>`, ...(m.listUnsubscribeMailto ? [`<mailto:${m.listUnsubscribeMailto}?subject=unsubscribe>`] : [])].join(', ');
  const headers = [
    `From: ${addr(m.fromName, fromAddress)}`,
    `To: ${addr(m.toName, m.to)}`,
    `Subject: ${enc(clean(m.subject))}`,
    `Message-ID: ${messageId}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    `List-Unsubscribe: ${unsub}`,
    'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    ...(m.inReplyTo ? [`In-Reply-To: ${clean(m.inReplyTo)}`] : []),
    ...(m.references?.length ? [`References: ${m.references.map(clean).join(' ')}`] : m.inReplyTo ? [`References: ${clean(m.inReplyTo)}`] : []),
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const part = (type: string, body: string) =>
    [`--${boundary}`, `Content-Type: ${type}; charset="UTF-8"`, 'Content-Transfer-Encoding: base64', '', Buffer.from(body, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n')].join('\r\n');
  const raw = [...headers, '', part('text/plain', m.text), part('text/html', m.html), `--${boundary}--`, ''].join('\r\n');
  return { raw, messageId };
}
