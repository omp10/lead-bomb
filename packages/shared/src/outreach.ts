import { foldArabic } from './fold-arabic';
import { createHmac } from 'node:crypto';
import { safeEqual } from './crypto';

/* ───────────────────────── Unsubscribe tokens ───────────────────────── */

/** Separate key derived from ENCRYPTION_KEY, so unsubscribe tokens cannot be used for anything else. */
function unsubscribeKey(encryptionKey: string) {
  return createHmac('sha256', Buffer.from(encryptionKey, 'base64')).update('appzeto-unsubscribe-v1').digest();
}

export interface UnsubscribePayload {
  /** Channel identifier being unsubscribed: e.g. "email:priya@shop.in". */
  target: string;
  contactId?: string;
}

/** URL-safe signed token. It does not expire: an unsubscribe link must keep working. */
export function signUnsubscribeToken(p: UnsubscribePayload, encryptionKey: string): string {
  const body = Buffer.from(JSON.stringify({ t: p.target, c: p.contactId ?? null })).toString('base64url');
  const sig = createHmac('sha256', unsubscribeKey(encryptionKey)).update(body).digest('base64url').slice(0, 32);
  return `${body}.${sig}`;
}

export function verifyUnsubscribeToken(token: string, encryptionKey: string): UnsubscribePayload | null {
  const [body, sig] = token.split('.');
  if (!body || !sig || body.length > 600) return null;
  const expected = createHmac('sha256', unsubscribeKey(encryptionKey)).update(body).digest('base64url').slice(0, 32);
  if (!safeEqual(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { t?: unknown; c?: unknown };
    if (typeof parsed.t !== 'string') return null;
    return { target: parsed.t, contactId: typeof parsed.c === 'string' ? parsed.c : undefined };
  } catch {
    return null;
  }
}

/* ───────────────────────── Opt-out detection ───────────────────────── */

/**
 * Always active, on top of the configurable phrases: a person who asks us to stop in their own
 * language must never depend on somebody having added the words in Settings.
 */
const BUILT_IN_OPT_OUTS = [
  'message mat karo', 'message mat karna', 'message mat bhejo', 'msg mat karo', 'msg mat bhejo', 'messages band karo', 'message band karo',
  'मैसेज मत करो', 'मैसेज मत भेजो', 'मैसेज मत कीजिए', 'मैसेज बंद करो', 'संदेश मत भेजो',
  'لا تراسلني', 'لا تراسلوني', 'لا ترسل لي رسائل', 'لا ترسلوا لي رسائل', 'توقف عن المراسلة', 'توقف عن الارسال', 'توقفوا عن المراسلة', 'اوقف الرسائل', 'اوقفوا الرسائل', 'الغاء الاشتراك', 'الغ الاشتراك', 'غير مهتم', 'لست مهتما',
];

/**
 * True when an inbound message asks us to stop. Only the prospect's own new text counts:
 * quoted history ("> ..." lines and "On … wrote:" blocks) is removed first so our own
 * footer ("unsubscribe") in a quoted reply does not trigger it.
 */
export function detectOptOut(text: string, phrases: string[]): string | null {
  const own = foldArabic(stripQuotedReply(text).toLowerCase());
  for (const p of [...phrases, ...BUILT_IN_OPT_OUTS]) {
    const phrase = foldArabic(p.trim().toLowerCase());
    if (!phrase) continue;
    const re = new RegExp(`(^|[^\\p{L}\\p{M}])${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "['’]")}([^\\p{L}\\p{M}]|$)`, 'iu');
    if (re.test(own)) return p;
  }
  return null;
}

/** Removes quoted previous messages and signatures from an email reply body. */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if (/^\s*On .+wrote:\s*$/i.test(line) || /^-{2,}\s*Original Message\s*-{2,}/i.test(line) || /^_{5,}/.test(line) || /^From: .+/i.test(line)) break;
    if (/^\s*>/.test(line)) continue;
    if (/^--\s*$/.test(line)) break; // signature delimiter
    out.push(line);
  }
  return out.join('\n').trim();
}

/** Auto-replies and bounces must never get an AI answer. */
export function classifyAutomated(from: string, subject: string, headers: Record<string, string> = {}): 'bounce' | 'auto_reply' | null {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  if (/mailer-daemon|postmaster/i.test(from) || /delivery status notification|undeliverable|delivery has failed|returned mail|failure notice/i.test(subject)) return 'bounce';
  if ((h['auto-submitted'] && h['auto-submitted'] !== 'no') || h['x-autoreply'] || h['x-autorespond'] || /^(auto|automatic) ?reply|out of (the )?office|on leave|vacation/i.test(subject)) return 'auto_reply';
  return null;
}

/* ───────────────────────── Guardrails for AI-written text ───────────────────────── */

export interface GuardrailContext {
  /** Approved text the model was given (knowledge chunks, pricing guidance). Claims found here are allowed. */
  approvedText: string;
  maxLength: number;
  /** Hosts links may point to. */
  allowedLinkHosts: string[];
}

export interface GuardrailViolation {
  rule: 'price' | 'timeline' | 'guarantee' | 'discount' | 'length' | 'link' | 'placeholder' | 'empty';
  detail: string;
}

const PRICE_RE = /(₹|£\s?\d|€\s?\d|\b(aed|sar|qar|kwd|bhd|omr|gbp|eur)\s?\d|\d[\d,.]*\s?(aed|sar|qar|kwd|bhd|omr|dirhams?|riyals?|dinars?|pounds|euros?)\b|\d[\d,.]*\s?(الف\s)?(درهم|ريال|دينار|دولار|جنيه)|\d[\d,.]*\s?(लाख|हज़ार|हजार|करोड़|रुपये|रुपए|रुपया)|rs\.?\s?\d|inr\s?\d|\$\s?\d|usd\s?\d|\d+\s?(k|lakh|lakhs|lac|crore)\b|\b\d[\d,]*\s?(rupees|dollars)\b)/i;
const TIMELINE_RE = /(خلال|في غضون)\s+(\d+\s+)?(يوم|يومين|ايام|اسبوع|اسبوعين|اسابيع|شهر|شهرين|اشهر)|\d+\s?(दिन|हफ्ते|हफ़्ते|महीने)\s?में|\b(in|within)\s+(\d+|one|two|three|four|five|six|a few)\s+(days?|weeks?|months?)\b|\bby (next|this) (week|month)\b/i;
const GUARANTEE_RE = /نضمن|مضمون|بدون مخاطر|गारंटी|\b(guarantee[ds]?|100\s?%|assured (results|roi)|risk[- ]free)\b/i;
const DISCOUNT_RE = /خصم|تخفيض|مجانا|डिस्काउंट|छूट|मुफ्त|मुफ़्त|\b(\d+\s?% (off|discount)|discount|special price|free of cost)\b/i;
const PLACEHOLDER_RE = /\[(name|company|your name|first name|insert[^\]]*)\]|\{\{[^}]+\}\}/i;

/**
 * Deterministic checks on AI-written text. A price, timeline, guarantee or discount is
 * only allowed when the same kind of statement appears in the approved material the
 * model was given; otherwise the message goes to a person instead of the prospect.
 */
export function checkGuardrails(text: string, ctx: GuardrailContext): GuardrailViolation[] {
  const v: GuardrailViolation[] = [];
  const body = foldArabic(text.trim());
  if (!body) return [{ rule: 'empty', detail: 'Empty message' }];
  if (body.length > ctx.maxLength) v.push({ rule: 'length', detail: `${body.length} characters (max ${ctx.maxLength})` });
  const approved = foldArabic(ctx.approvedText);
  const check = (rule: GuardrailViolation['rule'], re: RegExp) => {
    const m = re.exec(body);
    if (m && !re.test(approved)) v.push({ rule, detail: `"${m[0]}" is not backed by approved material` });
  };
  check('price', PRICE_RE);
  check('timeline', TIMELINE_RE);
  check('guarantee', GUARANTEE_RE);
  check('discount', DISCOUNT_RE);
  const ph = PLACEHOLDER_RE.exec(body);
  if (ph) v.push({ rule: 'placeholder', detail: `Unfilled placeholder ${ph[0]}` });
  for (const m of body.matchAll(/https?:\/\/([^\s/)>\]]+)/gi)) {
    const host = m[1]!.toLowerCase().replace(/^www\./, '');
    if (!ctx.allowedLinkHosts.some((h) => host === h || host.endsWith(`.${h}`))) v.push({ rule: 'link', detail: `Link to ${host} is not allowed` });
  }
  return v;
}

/* ───────────────────────── Send window ───────────────────────── */

export function inSendWindow(w: { timezone: string; days: number[]; startHour: number; endHour: number }, now = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: w.timezone, hour: 'numeric', weekday: 'short', hourCycle: 'h23' }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.find((p) => p.type === 'weekday')?.value ?? 'Mon') + 1;
  return w.days.includes(weekday) && hour >= w.startHour && hour < w.endHour;
}

/** Next moment the window opens, to the quarter hour (works for half-hour time zones such as IST), at most 8 days ahead. */
export function nextSendWindowStart(w: { timezone: string; days: number[]; startHour: number; endHour: number }, from = new Date()): Date {
  const step = 15 * 60_000;
  let t = Math.ceil((from.getTime() + 1) / step) * step;
  for (let i = 0; i < (8 * 24 * 60) / 15; i++, t += step) {
    if (inSendWindow(w, new Date(t))) return new Date(t);
  }
  return new Date(t);
}

/** WhatsApp free-form messages are only allowed within 24 h of the contact's last message. */
export function inWhatsAppServiceWindow(lastInboundAt: Date | null | undefined, now = new Date()): boolean {
  return Boolean(lastInboundAt && now.getTime() - lastInboundAt.getTime() < 24 * 3_600_000 - 5 * 60_000);
}

/* ───────────────────────── Inbound (provider-neutral) ───────────────────────── */

/** What every inbound channel is normalised to before it is stored as a WebhookEvent payload. */
export interface NormalizedInbound {
  channel: 'EMAIL' | 'WHATSAPP' | 'WEBCHAT';
  externalId: string;
  /** Gmail thread id, or the sender's E.164 number for WhatsApp. */
  threadId: string | null;
  /** Email address or E.164 phone number. */
  from: string;
  fromName: string | null;
  subject: string | null;
  text: string;
  rfcMessageId: string | null;
  references: string[];
  headers: Record<string, string>;
  receivedAt: string;
  /** True for replies simulated through the development endpoint. */
  isMock: boolean;
  /** Website chat, first message only: what the visitor typed about themselves. Never verified. */
  visitor?: { phone: string | null; email: string | null };
}
