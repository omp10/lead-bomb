import type { Duplex } from 'node:stream';
import { connect as tlsConnect } from 'node:tls';
import { buildMime, ChannelError, type EmailChannel, type InboundEmail, type OutboundEmail, type SendResult } from './types';

/**
 * An ordinary mailbox (Hostinger and most hosts): SMTP to send, IMAP to read replies, both over TLS.
 * Only the few commands we need, so no mail library is added. The password never appears in an error.
 */

export interface MailboxConfig {
  address: string;
  password: string;
  smtpHost: string;
  imapHost: string;
}

type Connect = (host: string, port: number) => Promise<Duplex>;

const TIMEOUT_MS = 25_000;
const MAX_MESSAGE_BYTES = 1_000_000;
const MAX_LINE_BYTES = 1_000_000;

const overTls: Connect = (host, port) =>
  new Promise((resolve, reject) => {
    const s = tlsConnect({ host, port, servername: host, minVersion: 'TLSv1.2' });
    s.setTimeout(TIMEOUT_MS, () => s.destroy(new Error(`${host} did not answer in time`)));
    s.once('secureConnect', () => resolve(s));
    s.once('error', reject);
  });

/** Reads lines and exact byte counts from a socket, in order. */
class Wire {
  private buf: Buffer = Buffer.alloc(0);
  private failed: Error | null = null;
  private wake: (() => void) | null = null;

  constructor(private readonly socket: Duplex) {
    const stop = (e: Error) => {
      this.failed ??= e;
      this.wake?.();
    };
    socket.on('data', (d: Buffer) => {
      this.buf = Buffer.concat([this.buf, d]);
      this.wake?.();
    });
    socket.on('error', stop);
    socket.on('close', () => stop(new Error('the mail server closed the connection')));
  }

  private async more() {
    if (this.failed) throw this.failed;
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((resolve, reject) => {
      this.wake = resolve;
      timer = setTimeout(() => reject(new Error('the mail server did not answer in time')), TIMEOUT_MS);
    }).finally(() => {
      clearTimeout(timer);
      this.wake = null;
    });
  }

  async line(): Promise<string> {
    for (;;) {
      const i = this.buf.indexOf('\r\n');
      if (i >= 0) {
        const l = this.buf.subarray(0, i).toString('latin1');
        this.buf = this.buf.subarray(i + 2);
        return l;
      }
      if (this.buf.length > MAX_LINE_BYTES) throw new Error('the mail server sent a line that is too long');
      await this.more();
    }
  }

  async bytes(n: number): Promise<Buffer> {
    if (n > MAX_MESSAGE_BYTES * 2) throw new Error('the mail server sent too much');
    while (this.buf.length < n) await this.more();
    const b = Buffer.from(this.buf.subarray(0, n));
    this.buf = this.buf.subarray(n);
    return b;
  }

  write(s: string) {
    this.socket.write(s);
  }

  end() {
    this.socket.destroy();
  }
}

const problem = (what: string, err: unknown) => (err instanceof ChannelError ? err : new ChannelError(`${what}: ${(err as Error).message}`, true));

export interface MailboxState {
  uidValidity: string;
  lastUid: number;
}

export class MailboxChannel implements EmailChannel {
  readonly isMock = false;
  readonly address: string;

  constructor(
    private readonly cfg: MailboxConfig,
    private readonly connect: Connect = overTls,
  ) {
    this.address = cfg.address.toLowerCase();
  }

  /* ───────────── Sending ───────────── */

  private async smtp<T>(run: (say: (cmd: string, ok: number, what: string) => Promise<string>, wire: Wire) => Promise<T>): Promise<T> {
    let wire: Wire | undefined;
    try {
      wire = new Wire(await this.connect(this.cfg.smtpHost, 465));
      const w = wire;
      const answer = async (ok: number, what: string) => {
        let line = await w.line();
        while (/^\d{3}-/.test(line)) line = await w.line();
        const code = Number(line.slice(0, 3));
        // 4xx is "try later"; a refused sign-in is fixed by a person, so the email waits instead of being lost.
        if (code !== ok) throw new ChannelError(`Mail server: ${what} not accepted (${line.slice(0, 200)})`, code < 500 || what === 'sign-in', String(code));
        return line;
      };
      const say = (cmd: string, ok: number, what: string) => {
        w.write(`${cmd}\r\n`);
        return answer(ok, what);
      };
      await answer(220, 'connection');
      await say(`EHLO ${this.address.split('@')[1]}`, 250, 'greeting');
      await say(`AUTH PLAIN ${Buffer.from(`\0${this.cfg.address}\0${this.cfg.password}`, 'utf8').toString('base64')}`, 235, 'sign-in');
      const out = await run(say, w);
      w.write('QUIT\r\n');
      return out;
    } catch (err) {
      throw problem('Mail server', err);
    } finally {
      wire?.end();
    }
  }

  async send(m: OutboundEmail): Promise<SendResult> {
    const to = m.to.trim();
    if (!/^[^\s<>@]+@[^\s<>@]+$/.test(to)) throw new ChannelError('That is not an email address', false);
    const { raw, messageId } = buildMime(m, this.address, this.address.split('@')[1]!);
    await this.smtp(async (say, wire) => {
      await say(`MAIL FROM:<${this.address}>`, 250, 'sender');
      await say(`RCPT TO:<${to}>`, 250, 'recipient');
      await say('DATA', 354, 'message');
      wire.write(`${raw.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..')}${raw.endsWith('\n') ? '' : '\r\n'}`);
      try {
        await say('.', 250, 'message');
      } catch (err) {
        if (err instanceof ChannelError) throw err;
        // The server may have taken it: sending again could reach the person twice.
        throw new ChannelError('The connection broke while sending, so it is not known whether the email went out. Check before sending it again.', false);
      }
    });
    // Mail has no thread ids: a thread is known by its first message.
    return { externalId: messageId, threadId: m.threadId || m.references?.[0] || m.inReplyTo || messageId, rfcMessageId: messageId, isMock: false };
  }

  /* ───────────── Reading ───────────── */

  private async imap<T>(run: (cmd: (text: string, what: string) => Promise<{ line: string; data: Buffer[] }[]>) => Promise<T>): Promise<T> {
    let wire: Wire | undefined;
    try {
      wire = new Wire(await this.connect(this.cfg.imapHost, 993));
      const w = wire;
      let n = 0;
      const cmd = async (text: string, what: string) => {
        const tag = `a${++n}`;
        w.write(`${tag} ${text}\r\n`);
        const out: { line: string; data: Buffer[] }[] = [];
        for (;;) {
          let line = await w.line();
          const data: Buffer[] = [];
          for (let m = /\{(\d+)\}$/.exec(line); m; m = /\{(\d+)\}$/.exec(line)) {
            data.push(await w.bytes(Number(m[1])));
            line = `${line.slice(0, m.index)}${await w.line()}`;
          }
          if (line.startsWith(`${tag} `)) {
            if (!/^\S+ OK\b/i.test(line)) throw new ChannelError(`Mailbox: ${what} not accepted`, true);
            return out;
          }
          out.push({ line, data });
        }
      };
      if (!/^\* (OK|PREAUTH)/i.test(await w.line())) throw new Error('the mailbox refused the connection');
      const quoted = (s: string) => `"${s.replace(/[\\"]/g, '\\$&')}"`;
      await cmd(`LOGIN ${quoted(this.cfg.address)} ${quoted(this.cfg.password)}`, 'sign-in');
      const result = await run(cmd);
      w.write('z LOGOUT\r\n');
      return result;
    } catch (err) {
      throw problem('Mailbox', err);
    } finally {
      wire?.end();
    }
  }

  /** Signs in to both servers and sends nothing. Throws with the reason when one refuses. */
  async check(): Promise<void> {
    await this.smtp(async () => undefined);
    await this.imap((cmd) => cmd('SELECT INBOX', 'inbox'));
  }

  /** New inbox messages after `since`; with no usable state, only where the inbox ends now. Leaves them unread. */
  async inboxSince(since: MailboxState | null, limit = 40): Promise<{ state: MailboxState; messages: InboundEmail[]; restarted: boolean }> {
    return this.imap(async (cmd) => {
      const box = (await cmd('SELECT INBOX', 'inbox')).map((r) => r.line).join('\n');
      const uidValidity = /\[UIDVALIDITY (\d+)\]/i.exec(box)?.[1];
      const uidNext = Number(/\[UIDNEXT (\d+)\]/i.exec(box)?.[1]);
      if (!uidValidity || !uidNext) throw new Error('the mailbox did not say where its messages end');
      if (!since || since.uidValidity !== uidValidity) return { state: { uidValidity, lastUid: uidNext - 1 }, messages: [], restarted: true };
      const found = await cmd(`UID SEARCH UID ${since.lastUid + 1}:*`, 'search');
      const uids = found
        .flatMap((r) => /^\* SEARCH\b(.*)$/i.exec(r.line)?.[1]?.trim().split(/\s+/) ?? [])
        .map(Number)
        .filter((u) => u > since.lastUid) // "n:*" always includes the last message
        .sort((a, b) => a - b)
        .slice(0, limit);
      const messages: InboundEmail[] = [];
      for (const uid of uids) {
        const r = (await cmd(`UID FETCH ${uid} (UID INTERNALDATE BODY.PEEK[]<0.${MAX_MESSAGE_BYTES}>)`, 'message')).find((x) => x.data.length);
        if (!r) continue; // deleted meanwhile
        const received = new Date(/INTERNALDATE "([^"]+)"/i.exec(r.line)?.[1]?.trim() ?? '');
        messages.push(parseEmail(r.data[0]!, `mailbox-${uidValidity}-${uid}`, Number.isNaN(received.getTime()) ? new Date() : received));
      }
      return { state: { uidValidity, lastUid: uids.at(-1) ?? since.lastUid }, messages, restarted: false };
    });
  }
}

/* ───────────── Reading one email ───────────── */

function decodeBytes(b: Buffer, charset: string | undefined): string {
  try {
    return new TextDecoder(charset || 'utf-8').decode(b);
  } catch {
    return b.toString('utf8');
  }
}

const quotedPrintable = (s: string) => Buffer.from(s.replace(/=[ \t]*\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1');

/** "=?UTF-8?B?…?=" in a header, and plain UTF-8 that some senders put there. */
function headerText(v: string): string {
  return Buffer.from(v, 'latin1')
    .toString('utf8')
    .replace(/(\?=)\s+(?==\?)/g, '$1')
    .replace(/=\?([^?*\s]+)(?:\*[^?]*)?\?([BbQq])\?([^?]*)\?=/g, (_, cs: string, enc: string, t: string) => decodeBytes(enc.toUpperCase() === 'B' ? Buffer.from(t, 'base64') : quotedPrintable(t.replace(/_/g, ' ')), cs));
}

function splitPart(raw: string): { headers: Record<string, string>; body: string } {
  const bare = /^\r?\n/.exec(raw);
  if (bare) return { headers: {}, body: raw.slice(bare[0].length) };
  const at = /\r?\n\r?\n/.exec(raw);
  const head = at ? raw.slice(0, at.index) : raw;
  const headers: Record<string, string> = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    // The first one counts: a second From or Subject is a trick.
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] ??= line.slice(i + 1).trim().slice(0, 8_000);
  }
  return { headers, body: at ? raw.slice(at.index + at[0].length) : '' };
}

const param = (v: string | undefined, name: string) => {
  const m = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i').exec(v ?? '');
  return m?.[1] ?? m?.[2];
};

interface Found {
  text?: string;
  html?: string;
  /** Headers of the message a bounce is about */
  original?: Record<string, string>;
}

function walk(raw: string, found: Found, depth = 0) {
  const { headers, body } = splitPart(raw);
  const type = (headers['content-type'] ?? 'text/plain').split(';')[0]!.trim().toLowerCase();
  if (type.startsWith('multipart/')) {
    const boundary = param(headers['content-type'], 'boundary');
    if (!boundary || depth > 8) return;
    const parts = `\n${body}`.split(new RegExp(`\\r?\\n--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)).slice(1, 60);
    for (const p of parts) {
      if (p.startsWith('--')) break;
      walk(p.replace(/^[ \t]*\r?\n/, ''), found, depth + 1);
    }
    return;
  }
  if (type === 'message/rfc822' || type === 'text/rfc822-headers') {
    found.original ??= splitPart(body).headers;
    return;
  }
  if (!type.startsWith('text/') || /^attachment/i.test(headers['content-disposition'] ?? '')) return;
  const enc = (headers['content-transfer-encoding'] ?? '').toLowerCase();
  const text = decodeBytes(enc === 'base64' ? Buffer.from(body, 'base64') : enc === 'quoted-printable' ? quotedPrintable(body) : Buffer.from(body, 'latin1'), param(headers['content-type'], 'charset'));
  if (type === 'text/html') found.html ??= text;
  else if (type === 'text/plain') found.text ??= text;
}

const NAMED: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"' };
const htmlToText = (h: string) =>
  h
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d{1,6});/g, (_, n: string) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&(nbsp|amp|lt|gt|quot);/gi, (_, n: string) => NAMED[n.toLowerCase()]!)
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const ids = (v: string | undefined) => v?.match(/<[^<>\s]{1,300}>/g) ?? [];
const clean = (s: string) => s.replaceAll('\0', '');

export function parseEmail(raw: Buffer, externalId: string, receivedAt: Date): InboundEmail {
  const source = raw.toString('latin1');
  const { headers } = splitPart(source);
  const found: Found = {};
  walk(source, found);
  const from = (headers.from ?? '').slice(0, 1_000);
  const address = (/<([^<>\s]+@[^<>\s]+)>\s*$/.exec(from)?.[1] ?? /[^<>\s"]+@[^<>\s"]+/.exec(from)?.[0] ?? from).toLowerCase();
  const name = from.includes('<') ? headerText(from.slice(0, from.lastIndexOf('<'))).replace(/^[\s"]+|[\s"]+$/g, '') : '';
  const references = ids(headers.references);
  const about = found.original;
  // A bounce often names our message only inside the copy it returns.
  const thread = references[0] ?? ids(headers['in-reply-to'])[0] ?? ids(about?.references)[0] ?? ids(about?.['message-id'])[0] ?? ids(headers['message-id'])[0] ?? externalId;
  return {
    externalId,
    threadId: thread,
    rfcMessageId: ids(headers['message-id'])[0] ?? null,
    references,
    from: clean(address),
    fromName: clean(name) || null,
    to: clean(headerText(headers.to ?? '')),
    subject: clean(headerText(headers.subject ?? '')),
    text: clean(found.text?.trim() ? found.text : found.html ? htmlToText(found.html) : '').slice(0, 50_000),
    receivedAt,
    headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, clean(headerText(v))])),
  };
}
