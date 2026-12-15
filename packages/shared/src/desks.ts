import { z } from 'zod';
import { isInternational } from './markets';

/**
 * Desks: the India team and the International team each have their own lead owners. A new
 * lead goes to the desk of its country, to the owner with the fewest open leads.
 */
export const DESKS = ['india', 'international'] as const;
export type Desk = (typeof DESKS)[number];

export const deskSchema = z.object({
  /** Users who own this desk's leads. Empty = leads stay unassigned (managers see them). */
  ownerIds: z.array(z.string().min(1).max(40)).max(50),
});
export const desksConfigSchema = z.object({ india: deskSchema, international: deskSchema });
export type DesksConfig = z.infer<typeof desksConfigSchema>;
export const DESKS_DEFAULT: DesksConfig = { india: { ownerIds: [] }, international: { ownerIds: [] } };

/** Leads without a known country belong to India. */
export const deskFor = (country?: string | null): Desk => (isInternational(country) ? 'international' : 'india');

/** Fair split: the owner with the fewest open leads goes next (ties: the order in settings). */
export function pickOwner(ownerIds: string[], openLeads: ReadonlyMap<string, number>): string | null {
  let best: string | null = null;
  for (const id of ownerIds) if (best === null || (openLeads.get(id) ?? 0) < (openLeads.get(best) ?? 0)) best = id;
  return best;
}
