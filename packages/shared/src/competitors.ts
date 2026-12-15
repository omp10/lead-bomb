/**
 * Businesses that sell what we sell are competitors, never prospects. The list lives in the
 * company profile (Setup → Company) and is matched as whole words against what a business
 * calls itself. Short all-capital words (IT, AI) must match their case: "it services" is not "IT services".
 */
export const COMPETITOR_TYPES = [
  'IT company', 'IT services', 'IT solutions', 'IT consulting', 'IT firm', 'IT software', 'IT staff augmentation', 'staff augmentation',
  'software company', 'software development', 'software developer', 'software solutions', 'software services', 'software agency', 'software house', 'custom software',
  'app development', 'application development', 'app developer', 'web development', 'web developer', 'web design', 'web designer', 'web designing',
  'website development', 'website developer', 'website design', 'website designer', 'website designing', 'custom websites',
  'infotech', 'infosystems', 'softech', 'webtech', 'AI services', 'AI agency', 'AI solutions', 'digital agency',
  'digital marketing company', 'digital marketing agency', 'digital marketing services', 'growth marketing', 'marketing agency', 'SEO company', 'SEO agency', 'SEO services',
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (w: string) =>
  w.length <= 3 && w === w.toUpperCase() ? escape(w) : [...w].map((c) => (c.toLowerCase() === c.toUpperCase() ? escape(c) : `[${c.toLowerCase()}${c.toUpperCase()}]`)).join('');

/** The first competitor type named in the text, or null. */
export function competitorType(text: string | null | undefined, types: readonly string[]): string | null {
  if (!text) return null;
  return types.find((t) => t.trim() && new RegExp(`(?<![\\p{L}\\p{N}])${t.trim().split(/\s+/).map(word).join('[\\s-]+')}(?![\\p{L}\\p{N}])`, 'u').test(text)) ?? null;
}

/** A search for a competitor type finds sellers of it, even when worded as "looking for app developer". */
export const withoutCompetitorSearches = <T>(items: T[], text: (item: T) => string, types: readonly string[]): T[] => items.filter((i) => !competitorType(text(i), types));
