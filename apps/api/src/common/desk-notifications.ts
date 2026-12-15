import { deskSql, Prisma, type PrismaClient } from '@appzeto/database';
import type { Desk } from '@appzeto/shared';

/**
 * Newest notifications for one side of the panel. A notification belongs to the side of the
 * lead its link opens (the lead itself, its conversation or its meeting). Notices about the
 * system (budget, failed services) have no lead and show on both sides.
 */
export async function deskNotificationIds(db: PrismaClient, userId: string, desk: Desk, o: { unread: boolean; limit: number }): Promise<string[]> {
  const idIn = (page: string) => Prisma.sql`substring(n.link from ${`^/${page}/([A-Za-z0-9_-]+)`}::text)`;
  const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT n.id FROM "Notification" n
    LEFT JOIN "Conversation" cv ON cv.id = ${idIn('inbox')}
    LEFT JOIN "Meeting" mt ON mt.id = ${idIn('meetings')}
    LEFT JOIN "Lead" l ON l.id = COALESCE(${idIn('leads')}, cv."leadId", mt."leadId")
    LEFT JOIN "Company" co ON co.id = l."companyId"
    WHERE n."userId" = ${userId} ${o.unread ? Prisma.sql`AND n."readAt" IS NULL` : Prisma.empty}
      AND (l.id IS NULL OR ${deskSql(desk)})
    ORDER BY n."createdAt" DESC LIMIT ${o.limit}`);
  return rows.map((r) => r.id);
}
