import { z } from 'zod';

export const meetingsConfigSchema = z.object({
  durationMinutes: z.number().int().min(15).max(120),
  /** How many options to offer the prospect. */
  slotCount: z.number().int().min(1).max(5),
  /** Earliest slot: now + this many hours. */
  minNoticeHours: z.number().min(0).max(72),
  /** Latest slot: within this many days. */
  horizonDays: z.number().int().min(1).max(30),
  /** Free time kept before and after every busy block. */
  bufferMinutes: z.number().int().min(0).max(60),
  /** When the sales team takes meetings (their time zone). Slots are shown to the prospect in theirs. */
  workingHours: z.object({
    timezone: z.string(),
    days: z.array(z.number().int().min(1).max(7)).min(1),
    startHour: z.number().min(0).max(23.5),
    endHour: z.number().min(0.5).max(24),
  }),
  /** Prospect time zone when the contact has none recorded. */
  defaultProspectTimezone: z.string(),
  /** Calendar of the connected Google account ("primary" = its main calendar). */
  calendarId: z.string().min(1),
  titleTemplate: z.string().min(3).max(120),
  reminderHoursBefore: z.array(z.number().min(0.25).max(72)).max(3),
  /** true = a person approves before the event is created, even after the prospect confirmed. */
  requireApprovalToBook: z.boolean(),
  /** Spread offered slots over different days when possible. */
  preferDifferentDays: z.boolean(),
});
export type MeetingsConfig = z.infer<typeof meetingsConfigSchema>;

export const DEFAULT_MEETINGS_CONFIG: MeetingsConfig = {
  durationMinutes: 30,
  slotCount: 3,
  minNoticeHours: 4,
  horizonDays: 7,
  bufferMinutes: 15,
  workingHours: { timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5], startHour: 11, endHour: 18 },
  defaultProspectTimezone: 'Asia/Kolkata',
  calendarId: 'primary',
  titleTemplate: '{us} × {company}: intro call',
  reminderHoursBefore: [24, 1],
  requireApprovalToBook: false,
  preferDifferentDays: true,
};

export interface Interval {
  start: Date;
  end: Date;
}

/** Wall-clock parts of an instant in a time zone. */
function zoned(t: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' }).formatToParts(t);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
    weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday')) + 1,
  };
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Free slots inside working hours, avoiding busy blocks (plus buffer), at least
 * `minNoticeHours` ahead. Candidates start on the quarter hour. Deterministic.
 */
export function generateSlots(busy: Interval[], cfg: MeetingsConfig, now = new Date(), count = cfg.slotCount): Interval[] {
  const step = 15 * 60_000;
  const dur = cfg.durationMinutes * 60_000;
  const buf = cfg.bufferMinutes * 60_000;
  const earliest = Math.ceil((now.getTime() + cfg.minNoticeHours * 3_600_000) / (30 * 60_000)) * (30 * 60_000);
  const latest = now.getTime() + cfg.horizonDays * 86_400_000;
  const wh = cfg.workingHours;
  const blocks = busy.map((b) => ({ start: b.start.getTime() - buf, end: b.end.getTime() + buf }));
  const free: Interval[] = [];
  for (let t = earliest; t + dur <= latest; t += step) {
    const s = zoned(new Date(t), wh.timezone);
    const e = zoned(new Date(t + dur), wh.timezone);
    if (!wh.days.includes(s.weekday) || s.date !== e.date) continue;
    if (s.minutes < wh.startHour * 60 || e.minutes > wh.endHour * 60) continue;
    if (blocks.some((b) => t < b.end && t + dur > b.start)) continue;
    free.push({ start: new Date(t), end: new Date(t + dur) });
  }
  if (!cfg.preferDifferentDays) return pickSpaced(free, count, 2 * 3_600_000);
  // One slot per day first (alternating morning/afternoon), then fill.
  const byDay = new Map<string, Interval[]>();
  for (const f of free) {
    const d = zoned(f.start, wh.timezone).date;
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d)!.push(f);
  }
  const picked: Interval[] = [];
  let i = 0;
  for (const slots of byDay.values()) {
    if (picked.length >= count) break;
    const prefer = i % 2 === 0 ? slots[0]! : slots[Math.floor(slots.length / 2)]!;
    picked.push(prefer);
    i++;
  }
  if (picked.length < count) {
    for (const f of pickSpaced(free, count * 3, 2 * 3_600_000)) {
      if (picked.length >= count) break;
      if (!picked.some((p) => Math.abs(p.start.getTime() - f.start.getTime()) < 2 * 3_600_000)) picked.push(f);
    }
  }
  return picked.sort((a, b) => a.start.getTime() - b.start.getTime()).slice(0, count);
}

function pickSpaced(free: Interval[], count: number, gapMs: number): Interval[] {
  const out: Interval[] = [];
  for (const f of free) {
    if (out.length >= count) break;
    if (!out.length || f.start.getTime() - out.at(-1)!.start.getTime() >= gapMs) out.push(f);
  }
  return out;
}

/** "Tue 16 Dec, 11:00–11:30 IST" style label in the prospect's time zone. */
export function formatSlot(slot: Interval, timeZone: string, language?: string | null): string {
  const day = new Intl.DateTimeFormat(language === 'ar' ? 'ar-AE-u-nu-latn-ca-gregory' : 'en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short' }).format(slot.start);
  const time = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  const tzName = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(slot.start).find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
  return `${day}${language === 'ar' ? '،' : ','} ${time(slot.start)}–${time(slot.end)} ${tzName === 'GMT+5:30' ? 'IST' : tzName}`;
}

/** Numbered list appended (by code, never by the model) to the message offering slots. */
export function formatSlotList(slots: Interval[], timeZone: string, language?: string | null): string {
  return slots.map((s, i) => `${i + 1}) ${formatSlot(s, timeZone, language)}`).join('\n');
}

/** True when two intervals overlap. */
export const overlaps = (a: Interval, b: Interval) => a.start < b.end && a.end > b.start;

export function renderTitle(template: string, company: string, us = ''): string {
  return template.replaceAll('{us}', () => us).replaceAll('{company}', () => company).slice(0, 200);
}
