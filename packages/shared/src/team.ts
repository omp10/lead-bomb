import { createHmac } from 'node:crypto';
import { z } from 'zod';

/* ───────────── WhatsApp commands from salespeople ───────────── */

export type TeamCommand =
  | { kind: 'take_over' | 'pause' | 'resume'; target: string | null }
  | { kind: 'send_demo'; demo: string; target: string | null }
  | { kind: 'today' }
  | { kind: 'hot' }
  | { kind: 'help' };

const tidy = (s?: string) => s?.replace(/^(?:the|a|an|chat with|for|lead)\s+/i, '').replace(/[.!?]+$/, '').trim() || null;

/** Understands a short instruction. Anything unclear is "help": a wrong guess would message a prospect. */
export function parseTeamCommand(raw: string): TeamCommand {
  const text = raw.replace(/\s+/g, ' ').trim().slice(0, 300);
  let m = /^(?:take ?over|taking over|i(?:'|’)?ll take it|i(?:'|’)?ll call|mine|main dekhta hoon|main dekhti hoon)\b[ :,-]*(.*)$/i.exec(text);
  if (m) return { kind: 'take_over', target: tidy(m[1]) };
  m = /^pause\b[ :,-]*(.*)$/i.exec(text);
  if (m) return { kind: 'pause', target: tidy(m[1]) };
  m = /^(?:resume|hand back|give back|ai on)\b[ :,-]*(.*)$/i.exec(text);
  if (m) return { kind: 'resume', target: tidy(m[1]) };
  m = /^send\b(?: them)?(?: the| a| an)? (.+)$/i.exec(text);
  if (m) {
    // "send the food demo to Spice Route"
    const to = /^(.*?)\s+to\s+(.+)$/i.exec(m[1]!);
    const demo = (to ? to[1]! : m[1]!).replace(/[.!?]+$/, '').trim();
    return demo ? { kind: 'send_demo', demo, target: to ? tidy(to[2]) : null } : { kind: 'help' };
  }
  if (/^(?:today|report|aaj|my day)[.!?]*$/i.test(text)) return { kind: 'today' };
  if (/^(?:hot|hot leads|leads)[.!?]*$/i.test(text)) return { kind: 'hot' };
  return { kind: 'help' };
}

const FILLER = new Set(['the', 'a', 'an', 'demo', 'app', 'our', 'link', 'please']);
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9ऀ-ॿ]+/).filter((w) => w.length > 1);

/** Demos whose details contain every meaningful word asked for; the kind ("video", "brochure") counts too. */
export function matchDemos<T extends { title: string; description: string; kind: string; offeringSlugs: string[]; industry?: string | null }>(query: string, demos: T[]): T[] {
  const wanted = words(query).filter((w) => !FILLER.has(w));
  if (!wanted.length) return demos.length === 1 ? demos : [];
  const has = (hay: string[], w: string) => hay.some((h) => h === w || (w.length > 3 && h.startsWith(w)) || (h.length > 3 && w.startsWith(h)));
  const inTitle = demos.filter((d) => wanted.every((w) => has(words(`${d.title} ${d.kind}`), w)));
  if (inTitle.length) return inTitle;
  return demos.filter((d) => wanted.every((w) => has(words([d.title, d.description, d.kind, d.industry ?? '', ...d.offeringSlugs].join(' ')), w)));
}

/* ───────────── Local time for reports and reminders ───────────── */

/** Calendar day and hour in a person's own time zone (India when the zone is not valid). */
export function localDayHour(timezone: string, now = new Date()): { day: string; hour: number } {
  const read = (tz: string) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((p) => [p.type, p.value]));
  let p: Record<string, string>;
  try {
    p = read(timezone);
  } catch {
    p = read('Asia/Kolkata');
  }
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

/** Nobody is woken up for a waiting lead: hand-ons run between 08:00 and 21:00 local time. */
export const awake = (timezone: string, now = new Date()) => {
  const { hour } = localDayHour(timezone, now);
  return hour >= 8 && hour < 21;
};

/* ───────────── Events sent to n8n ───────────── */

export const ENGINE_EVENTS = ['lead.created', 'lead.ultra_hot', 'meeting.booked', 'deal.won'] as const;
export type EngineEventType = (typeof ENGINE_EVENTS)[number];

export const eventsConfigSchema = z.object({
  /** Where events are posted (an n8n Webhook node). Empty = off. */
  url: z.url({ protocol: /^https$/ }).max(500).nullable(),
  types: z.array(z.enum(ENGINE_EVENTS)),
});
export type EventsConfig = z.infer<typeof eventsConfigSchema>;
export const EVENTS_DEFAULT: EventsConfig = { url: null, types: [...ENGINE_EVENTS] };

/** Signing secret for outgoing events. Derived, so nothing extra has to be stored. */
export const eventSigningSecret = (encryptionKey: string) => createHmac('sha256', encryptionKey).update('engine-events:v1').digest('hex');
/** Header value: the receiver recomputes HMAC-SHA256 over `<timestamp>.<body>`. */
export const signEvent = (secret: string, timestamp: string, body: string) => `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

/** Minutes until the next try: 1, 5, 25, 125 and then a day; null = give up. */
export const eventRetryMinutes = (attempts: number): number | null => ([1, 5, 25, 125, 1440][attempts - 1] ?? null);
