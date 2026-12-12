import { buildMime, ChannelError, type EmailChannel, type InboundEmail, type OutboundEmail, type SendResult } from './types';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

/** Least privilege: send mail, read replies, check free/busy, manage the events we create. */
export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.freebusy',
  'https://www.googleapis.com/auth/calendar.events',
];
/** @deprecated use GOOGLE_SCOPES */
export const GMAIL_SCOPES = GOOGLE_SCOPES;
export const CALENDAR_SCOPES = GOOGLE_SCOPES.filter((s) => s.includes('/calendar.'));

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function googleAuthUrl(cfg: GoogleOAuthConfig, state: string, scopes = GOOGLE_SCOPES): string {
  const p = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    scope: scopes.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });
  return `${AUTH_URL}?${p}`;
}

export async function googleTokenRequest(body: Record<string, string>) {
  const res = await fetch(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body), signal: AbortSignal.timeout(15_000) });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ChannelError(`Google token error: ${String(json.error_description ?? json.error ?? res.status)}`, res.status >= 500, String(json.error ?? ''));
  return json as { access_token: string; expires_in: number; refresh_token?: string; scope?: string; id_token?: string };
}

export async function exchangeGoogleCode(cfg: GoogleOAuthConfig, code: string) {
  const t = await googleTokenRequest({ code, client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: cfg.redirectUri, grant_type: 'authorization_code' });
  if (!t.refresh_token) throw new ChannelError('Google did not return a refresh token; remove the app from the account and connect again.', false);
  // The ID token is from Google's token endpoint over TLS; we only read the email claim for display.
  const email = t.id_token ? (JSON.parse(Buffer.from(t.id_token.split('.')[1]!, 'base64url').toString()) as { email?: string }).email : undefined;
  return { refreshToken: t.refresh_token, scopes: (t.scope ?? '').split(' ').filter(Boolean), email: email ?? null };
}

/** Gmail over its REST API with a stored refresh token. */
export class GmailChannel implements EmailChannel {
  readonly isMock = false;
  private accessToken?: { value: string; expiresAt: number };

  constructor(
    private readonly cfg: { clientId: string; clientSecret: string; refreshToken: string },
    readonly address: string,
  ) {}

  private async token(): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt > Date.now() + 60_000) return this.accessToken.value;
    const t = await googleTokenRequest({ client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret, refresh_token: this.cfg.refreshToken, grant_type: 'refresh_token' });
    this.accessToken = { value: t.access_token, expiresAt: Date.now() + t.expires_in * 1000 };
    return t.access_token;
  }

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${API}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${await this.token()}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ChannelError(`Gmail ${res.status}: ${text.slice(0, 300)}`, res.status === 429 || res.status >= 500, String(res.status));
    }
    return (await res.json()) as T;
  }

  async send(m: OutboundEmail): Promise<SendResult> {
    const { raw, messageId } = buildMime(m, this.address, this.address.split('@')[1] ?? 'appzeto.local');
    const sent = await this.call<{ id: string; threadId: string }>('/messages/send', {
      method: 'POST',
      body: JSON.stringify({ raw: Buffer.from(raw).toString('base64url'), ...(m.threadId ? { threadId: m.threadId } : {}) }),
    });
    // Gmail may replace our Message-ID; read back the one recipients will reply to.
    const meta = await this.call<{ payload?: { headers?: { name: string; value: string }[] } }>(`/messages/${sent.id}?format=metadata&metadataHeaders=Message-ID`).catch(() => null);
    const actual = meta?.payload?.headers?.find((h) => h.name.toLowerCase() === 'message-id')?.value ?? messageId;
    return { externalId: sent.id, threadId: sent.threadId, rfcMessageId: actual, isMock: false };
  }

  async currentHistoryId(): Promise<string> {
    return (await this.call<{ historyId: string }>('/profile')).historyId;
  }

  /** New INBOX messages since `startHistoryId`. Returns null when the id is too old (resync needed). */
  async inboxChangesSince(startHistoryId: string): Promise<{ messages: { id: string; threadId: string }[]; historyId: string } | null> {
    const out: { id: string; threadId: string }[] = [];
    let pageToken: string | undefined;
    let historyId = startHistoryId;
    try {
      do {
        const q = new URLSearchParams({ startHistoryId, historyTypes: 'messageAdded', labelId: 'INBOX', maxResults: '100', ...(pageToken ? { pageToken } : {}) });
        const page = await this.call<{ history?: { messagesAdded?: { message: { id: string; threadId: string } }[] }[]; historyId: string; nextPageToken?: string }>(`/history?${q}`);
        for (const h of page.history ?? []) for (const a of h.messagesAdded ?? []) out.push(a.message);
        historyId = page.historyId;
        pageToken = page.nextPageToken;
      } while (pageToken);
    } catch (err) {
      if (err instanceof ChannelError && err.code === '404') return null;
      throw err;
    }
    return { messages: out, historyId };
  }

  async getMessage(id: string): Promise<InboundEmail> {
    type Part = { mimeType?: string; body?: { data?: string }; parts?: Part[]; headers?: { name: string; value: string }[] };
    const msg = await this.call<{ id: string; threadId: string; internalDate: string; payload: Part }>(`/messages/${id}?format=full`);
    const headers = Object.fromEntries((msg.payload.headers ?? []).map((h) => [h.name.toLowerCase(), h.value]));
    const find = (p: Part, type: string): string | null => {
      if (p.mimeType === type && p.body?.data) return Buffer.from(p.body.data, 'base64url').toString('utf8');
      for (const c of p.parts ?? []) {
        const r = find(c, type);
        if (r) return r;
      }
      return null;
    };
    const html = find(msg.payload, 'text/html');
    const text = find(msg.payload, 'text/plain') ?? (html ? html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '').replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ') : '');
    const fromHeader = headers.from ?? '';
    const m = /^(?:"?([^"<]*)"?\s*)?<?([^<>\s]+@[^<>\s]+)>?$/.exec(fromHeader.trim());
    return {
      externalId: msg.id,
      threadId: msg.threadId,
      rfcMessageId: headers['message-id'] ?? null,
      references: (headers.references ?? '').split(/\s+/).filter(Boolean),
      from: (m?.[2] ?? fromHeader).toLowerCase(),
      fromName: m?.[1]?.trim() || null,
      to: headers.to ?? '',
      subject: headers.subject ?? '',
      text: text.slice(0, 50_000),
      receivedAt: new Date(Number(msg.internalDate)),
      headers,
    };
  }
}
