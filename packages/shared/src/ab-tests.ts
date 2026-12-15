import { z } from 'zod';

/** A/B tests beside the opener tests: when a first email goes out, and which demo is shared. */
export const testsConfigSchema = z.object({ sendTimes: z.boolean(), demos: z.boolean() });
export type TestsConfig = z.infer<typeof testsConfigSchema>;
export const TESTS_DEFAULT: TestsConfig = { sendTimes: true, demos: true };

/** Only interchangeable demos compete. Portfolio items and case studies differ per client, so they are never hidden. */
export const TESTED_DEMO_KINDS: readonly string[] = ['VIDEO', 'WEB_DEMO', 'BROCHURE'];

const SLOT_HOURS = 2;

/** The send window cut into two-hour slots, morning and afternoon alternating so the first test compares both. */
export function sendSlots(w: { startHour: number; endHour: number }): string[] {
  const slots: string[] = [];
  for (let h = w.startHour; h + SLOT_HOURS <= w.endHour; h += SLOT_HOURS) slots.push(`${h}-${h + SLOT_HOURS}`);
  const half = Math.ceil(slots.length / 2);
  return slots.slice(0, half).flatMap((s, i) => [s, slots[half + i]]).filter((s): s is string => Boolean(s));
}

/** Narrows a send window to one slot; null when the slot no longer fits (the window was changed). */
export function windowForSlot<W extends { startHour: number; endHour: number }>(w: W, slot: string): W | null {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(slot);
  if (!m) return null;
  const [startHour, endHour] = [Number(m[1]), Number(m[2])];
  return startHour < endHour && startHour >= w.startHour && endHour <= w.endHour ? { ...w, startHour, endHour } : null;
}

/** Demos that can replace each other: same agent, desk setting, offerings and kind. */
export const demoSegment = (agentKey: string | null | undefined, d: { kind: string; desk: string; offeringSlugs: string[] }) =>
  [agentKey ?? 'any', d.desk, [...d.offeringSlugs].sort().join('+') || 'any', d.kind].join('|');

/** What to add so a segment always compares two options: untried values, in order. */
export function challengersNeeded(candidates: string[], existing: { value: string; status: string }[]): string[] {
  const live = existing.filter((v) => v.status !== 'RETIRED' && candidates.includes(v.value)).length;
  const known = new Set(existing.map((v) => v.value));
  return candidates.filter((c) => !known.has(c)).slice(0, Math.max(0, 2 - live));
}
