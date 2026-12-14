/**
 * The training loop's pure rules: grouping repeat questions, opener test segments and
 * deciding a winner only when the difference is real.
 */

/** Lower-case, no punctuation or filler, so "What's the price??" and "what is the price" group together. */
export function questionKey(q: string) {
  return q
    .toLowerCase()
    .replace(/what's/g, 'what is')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !['the', 'a', 'an', 'is', 'are', 'do', 'does', 'you', 'your', 'please', 'can', 'i', 'we', 'of', 'for', 'to'].includes(w))
    .join(' ')
    .slice(0, 200);
}

/** Opener tests run per agent, city and language. */
export const openerSegment = (city: string | null | undefined, language = 'en') => `${(city ?? 'any').trim().toLowerCase() || 'any'}|${language}`;

export interface VariantResult {
  id: string;
  /** Leads whose first email used this opener */
  sent: number;
  replies: number;
  meetings: number;
}

export const AB_MIN_SENT = 30;

/** A reply counts 1, a booked meeting 3 more: meetings are what we actually want. */
const score = (v: VariantResult) => (v.replies + 3 * v.meetings) / Math.max(1, v.sent);

/**
 * Picks the winner of two variants, or null when it is too early or too close to call.
 * Needs AB_MIN_SENT each and a one-sided two-proportion z-test on replies above 1.64 (95%),
 * or a meeting-weighted score at least twice as high with 3+ more meetings.
 */
export function decideWinner(a: VariantResult, b: VariantResult): { winner: string; loser: string; reason: string } | null {
  if (a.sent < AB_MIN_SENT || b.sent < AB_MIN_SENT) return null;
  const [hi, lo] = score(a) >= score(b) ? [a, b] : [b, a];
  const p1 = hi.replies / hi.sent;
  const p2 = lo.replies / lo.sent;
  const p = (hi.replies + lo.replies) / (hi.sent + lo.sent);
  const se = Math.sqrt(p * (1 - p) * (1 / hi.sent + 1 / lo.sent));
  const z = se > 0 ? (p1 - p2) / se : 0;
  if (z >= 1.64) return { winner: hi.id, loser: lo.id, reason: `Reply rate ${(p1 * 100).toFixed(1)}% vs ${(p2 * 100).toFixed(1)}% (z=${z.toFixed(2)})` };
  if (hi.meetings - lo.meetings >= 3 && score(hi) >= 2 * score(lo)) return { winner: hi.id, loser: lo.id, reason: `${hi.meetings} meetings vs ${lo.meetings}` };
  return null;
}

/** Fair split: the variant with fewer sends goes next (ties: the older one). */
export function pickVariant<T extends { id: string; sent: number }>(variants: T[]): T | null {
  if (!variants.length) return null;
  return [...variants].sort((x, y) => x.sent - y.sent)[0]!;
}
