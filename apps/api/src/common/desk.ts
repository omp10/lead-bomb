import { deskWhere, type Prisma } from '@appzeto/database';
import { type Desk, DESKS } from '@appzeto/shared';

/**
 * The panel has two sides, India and International. The browser names its side on every
 * request in this header, and lists answer with that side only. It is a view, not a
 * permission: without the header (API clients, n8n) lists cover both.
 */
export const DESK_HEADER = 'x-az-desk';

export function deskFromHeader(value: unknown): Desk | undefined {
  return DESKS.find((d) => d === value);
}

/** AND-ready filter for lists of leads. */
export const onDesk = (desk?: Desk): Prisma.LeadWhereInput => (desk ? { AND: [deskWhere(desk)] } : {});

/** The same for lists of things that always have a lead. */
export const viaDesk = (desk?: Desk) => (desk ? { AND: [{ lead: deskWhere(desk) }] } : {});

/** For things that may have no lead yet; those belong to the main (India) panel. */
export const viaDeskOrNone = (desk?: Desk) =>
  !desk ? {} : { AND: [desk === 'india' ? { OR: [{ leadId: null }, { lead: { is: deskWhere(desk) } }] } : { lead: { is: deskWhere(desk) } }] };
