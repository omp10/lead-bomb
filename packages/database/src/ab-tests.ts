import { challengersNeeded, type VariantResult } from '@appzeto/shared';
import type { PrismaClient, TestKind } from './generated/prisma/client';

/**
 * Results per option, counted from real leads so nothing can drift.
 * SEND_TIME: first emails sent, leads that replied, meetings.
 * DEMO: leads the demo was shared with, leads that opened it ("replies"), meetings booked afterwards.
 */
export async function testResults(db: PrismaClient): Promise<Map<string, VariantResult>> {
  const rows = await db.$queryRaw<{ id: string; sent: bigint; replies: bigint; meetings: bigint }[]>`
    SELECT v.id,
      COUNT(l.id) FILTER (WHERE l."lastContactedAt" IS NOT NULL) AS sent,
      COUNT(l.id) FILTER (WHERE l."lastContactedAt" IS NOT NULL AND EXISTS (SELECT 1 FROM "Conversation" c JOIN "Message" m ON m."conversationId" = c.id
        WHERE c."leadId" = l.id AND m.direction = 'INBOUND' AND m."authorType" = 'PROSPECT')) AS replies,
      COUNT(l.id) FILTER (WHERE l."lastContactedAt" IS NOT NULL AND EXISTS (SELECT 1 FROM "Meeting" mt WHERE mt."leadId" = l.id AND mt.status IN ('CONFIRMED','RESCHEDULED','COMPLETED'))) AS meetings
    FROM "TestVariant" v LEFT JOIN "Lead" l ON l."sendTimeVariantId" = v.id
    WHERE v.kind = 'SEND_TIME' GROUP BY v.id
    UNION ALL
    SELECT v.id,
      COUNT(DISTINCT d."leadId") AS sent,
      COUNT(DISTINCT d."leadId") FILTER (WHERE d.opens > 0) AS replies,
      COUNT(DISTINCT d."leadId") FILTER (WHERE EXISTS (SELECT 1 FROM "Meeting" mt WHERE mt."leadId" = d."leadId" AND mt."createdAt" > d."createdAt" AND mt.status IN ('CONFIRMED','RESCHEDULED','COMPLETED'))) AS meetings
    FROM "TestVariant" v
      LEFT JOIN ("DemoLink" d JOIN "Lead" dl ON dl.id = d."leadId"
        LEFT JOIN "Campaign" dc ON dc.id = dl."campaignId" LEFT JOIN "SalesAgent" a ON a.id = dc."agentId")
      ON d."assetId" = v.value AND COALESCE(a.key, 'any') = split_part(v.segment, '|', 1)
    WHERE v.kind = 'DEMO' GROUP BY v.id`;
  return new Map(rows.map((r) => [r.id, { id: r.id, sent: Number(r.sent), replies: Number(r.replies), meetings: Number(r.meetings) }]));
}

/** The live options of a segment, topped up to two from `candidates`. Safe to call at the same time from several jobs. */
export async function liveVariants(db: PrismaClient, kind: TestKind, segment: string, candidates: string[]) {
  let rows = await db.testVariant.findMany({ where: { kind, segment }, orderBy: { createdAt: 'asc' } });
  const add = challengersNeeded(candidates, rows);
  if (add.length) {
    await db.testVariant.createMany({ data: add.map((value) => ({ kind, segment, value })), skipDuplicates: true });
    rows = await db.testVariant.findMany({ where: { kind, segment }, orderBy: { createdAt: 'asc' } });
  }
  return rows.filter((v) => v.status !== 'RETIRED' && candidates.includes(v.value));
}
