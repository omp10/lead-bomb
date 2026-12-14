import type { AiService } from '@appzeto/ai';
import { notifyLeadOwners, type PrismaClient, type SalesAgent } from '@appzeto/database';
import { decideWinner, openerSegment, pickVariant, PERMISSIONS, questionKey, type VariantResult } from '@appzeto/shared';
import type { Logger } from 'pino';
import { z } from 'zod';

/**
 * The training loop. Nothing here retrains a model: agents learn from approved knowledge
 * (answers a person gave in "Teach me"), approved example conversations, and opener tests
 * whose winners are kept. A person approves every new piece of knowledge and every example.
 */

/* ───────────── Opener A/B tests ───────────── */

/**
 * Returns the opener for a first email to a lead of this agent in this city. Seeds the
 * segment with two openers (the playbook angle and its first pain point) the first time.
 */
export async function chooseOpener(prisma: PrismaClient, agent: SalesAgent, city: string | null) {
  const segment = openerSegment(city);
  let variants = await prisma.openerVariant.findMany({
    where: { agentId: agent.id, segment, status: { in: ['ACTIVE', 'WINNER'] } },
    include: { _count: { select: { leads: true } } },
    orderBy: { createdAt: 'asc' },
  });
  if (!variants.length) {
    const seeds = [
      { angle: agent.openingAngle, origin: 'seed' },
      agent.painPoints[0] ? { angle: `Lead with this problem: ${agent.painPoints[0]}`, origin: 'playbook pain point' } : null,
    ].filter((x): x is { angle: string; origin: string } => Boolean(x?.angle.trim()));
    if (!seeds.length) return null;
    await prisma.openerVariant.createMany({ data: seeds.map((s) => ({ agentId: agent.id, segment, angle: s.angle.slice(0, 600), origin: s.origin })) });
    variants = await prisma.openerVariant.findMany({ where: { agentId: agent.id, segment, status: 'ACTIVE' }, include: { _count: { select: { leads: true } } }, orderBy: { createdAt: 'asc' } });
  }
  const pick = pickVariant(variants.map((v) => ({ id: v.id, angle: v.angle, sent: v._count.leads })));
  return pick ? { id: pick.id, angle: pick.angle } : null;
}

/** Sends, replies and meetings per variant (counted from leads, so nothing can drift). */
export async function variantResults(prisma: PrismaClient, variantIds: string[]): Promise<VariantResult[]> {
  if (!variantIds.length) return [];
  const rows = await prisma.$queryRaw<{ id: string; sent: bigint; replies: bigint; meetings: bigint }[]>`
    SELECT v.id,
      COUNT(l.id) FILTER (WHERE l."lastContactedAt" IS NOT NULL) AS sent,
      COUNT(l.id) FILTER (WHERE EXISTS (SELECT 1 FROM "Conversation" c JOIN "Message" m ON m."conversationId" = c.id
        WHERE c."leadId" = l.id AND m.direction = 'INBOUND' AND m."authorType" = 'PROSPECT')) AS replies,
      COUNT(l.id) FILTER (WHERE EXISTS (SELECT 1 FROM "Meeting" mt WHERE mt."leadId" = l.id AND mt.status IN ('CONFIRMED','RESCHEDULED','COMPLETED'))) AS meetings
    FROM "OpenerVariant" v LEFT JOIN "Lead" l ON l."openerVariantId" = v.id
    WHERE v.id = ANY(${variantIds}) GROUP BY v.id`;
  return rows.map((r) => ({ id: r.id, sent: Number(r.sent), replies: Number(r.replies), meetings: Number(r.meetings) }));
}

const challengerSchema = z.object({ angle: z.string() });

/**
 * Weekly: in every segment with two live openers, keep a clear winner, retire the loser and
 * add a new challenger (written by the AI from the playbook, or the next pain point).
 */
export async function reviewOpeners(deps: { prisma: PrismaClient; ai: AiService; log: Logger }) {
  const { prisma } = deps;
  const live = await prisma.openerVariant.findMany({ where: { status: { in: ['ACTIVE', 'WINNER'] } }, include: { agent: true } });
  const groups = new Map<string, typeof live>();
  for (const v of live) groups.set(`${v.agentId}|${v.segment}`, [...(groups.get(`${v.agentId}|${v.segment}`) ?? []), v]);
  const decided: string[] = [];
  for (const vs of groups.values()) {
    if (vs.length < 2) continue;
    const [a, b] = vs.slice(-2);
    const results = await variantResults(prisma, [a!.id, b!.id]);
    const ra = results.find((r) => r.id === a!.id);
    const rb = results.find((r) => r.id === b!.id);
    if (!ra || !rb) continue;
    const verdict = decideWinner(ra, rb);
    if (!verdict) continue;
    const winner = vs.find((v) => v.id === verdict.winner)!;
    const agent = winner.agent;
    await prisma.$transaction([
      prisma.openerVariant.update({ where: { id: verdict.winner }, data: { status: 'WINNER', decidedAt: new Date() } }),
      prisma.openerVariant.update({ where: { id: verdict.loser }, data: { status: 'RETIRED', decidedAt: new Date() } }),
    ]);
    const tried = new Set((await prisma.openerVariant.findMany({ where: { agentId: agent.id, segment: winner.segment }, select: { angle: true } })).map((v) => v.angle));
    let angle = agent.painPoints.map((p) => `Lead with this problem: ${p}`).find((p) => !tried.has(p)) ?? null;
    let origin = 'playbook pain point';
    const res = await deps.ai
      .structured({
        route: 'background',
        operation: 'learning.challenger',
        schemaName: 'challenger',
        maxOutputTokens: 200,
        instructions:
          'Write ONE new opening angle (one or two sentences) for a first sales email. It must be different from the angles already tried, and must not invent facts, prices or results. Plain text.',
        input: `Agent: ${agent.name}. Customer: ${agent.targetProfile}\nPain points: ${agent.painPoints.join('; ')}\nCurrent winner: ${winner.angle}\nAlready tried:\n${[...tried].map((t) => `- ${t}`).join('\n')}`,
        schema: challengerSchema,
        mock: () => ({ angle: '' }),
      })
      .catch(() => null);
    if (res && !res.isMock && res.data.angle.trim() && !tried.has(res.data.angle.trim())) {
      angle = res.data.angle.trim();
      origin = 'ai challenger';
    }
    if (angle) await prisma.openerVariant.create({ data: { agentId: agent.id, segment: winner.segment, angle: angle.slice(0, 600), origin } });
    decided.push(`${agent.name} (${winner.segment}): kept "${winner.angle.slice(0, 80)}". ${verdict.reason}`);
  }
  if (decided.length) {
    const admins = await prisma.user.findMany({ where: { isActive: true, role: { permissions: { some: { permission: { key: PERMISSIONS.SETTINGS_MANAGE } } } } }, select: { id: true } });
    await prisma.notification.createMany({ data: admins.map((u) => ({ userId: u.id, type: 'learning.opener_winner', title: `Opener tests: ${decided.length} winner${decided.length === 1 ? '' : 's'} kept`, body: decided.join('\n').slice(0, 2_000), link: '/sales-agents' })) });
  }
  deps.log.info({ segments: groups.size, decided: decided.length }, 'opener review done');
  return { segments: groups.size, decided };
}

/* ───────────── Teach me ───────────── */

/** Records a question the agent could not answer; repeats of an open question are counted, not duplicated. */
export async function recordTeachQuestion(prisma: PrismaClient, q: { question: string; leadId: string; conversationId: string; agentKey: string | null }) {
  const question = q.question.trim().slice(0, 500);
  const key = questionKey(question);
  if (key.length < 3) return null;
  const open = await prisma.teachQuestion.findFirst({ where: { questionKey: key, status: 'OPEN' } });
  if (open) return prisma.teachQuestion.update({ where: { id: open.id }, data: { timesAsked: { increment: 1 } } });
  const created = await prisma.teachQuestion.create({ data: { question, questionKey: key, leadId: q.leadId, conversationId: q.conversationId, agentKey: q.agentKey } });
  await notifyLeadOwners(prisma, q.leadId, { type: 'learning.question', title: 'An agent needs an answer', body: `"${question}". Answer it once in Teach me and every agent can use it.`, link: '/teach' });
  return created;
}

/* ───────────── Examples from won conversations ───────────── */

/** After a meeting is booked, the conversation is offered as an example (a person approves it). */
export async function suggestExample(prisma: PrismaClient, leadId: string) {
  const conv = await prisma.conversation.findFirst({
    where: { leadId, messages: { some: { direction: 'INBOUND', authorType: 'PROSPECT' } } },
    orderBy: { lastMessageAt: { sort: 'desc', nulls: 'last' } },
    include: {
      messages: { where: { status: { notIn: ['REJECTED', 'DRAFT', 'PENDING_APPROVAL'] } }, orderBy: { createdAt: 'asc' }, take: 30, select: { direction: true, body: true } },
      lead: { select: { company: { select: { city: true, country: true } }, campaign: { select: { agentId: true } } } },
    },
  });
  if (!conv || conv.messages.length < 2) return null;
  if (await prisma.conversationExample.findUnique({ where: { conversationId: conv.id } })) return null;
  const transcript = conv.messages
    .map((m) => `${m.direction === 'INBOUND' ? 'PROSPECT' : 'US'}: ${m.body.replace(/\n{3,}/g, '\n\n').slice(0, 1_200)}`)
    .join('\n\n')
    .slice(0, 12_000);
  return prisma.conversationExample.create({
    data: { conversationId: conv.id, agentId: conv.lead.campaign?.agentId ?? null, city: conv.lead.company.city, country: conv.lead.company.country, transcript },
  });
}

/** Up to two approved examples for this agent, same city first; shown to the agent as models of what works. */
export async function approvedExamples(prisma: PrismaClient, agentId: string | null | undefined, city: string | null | undefined) {
  if (!agentId) return [];
  const rows = await prisma.conversationExample.findMany({ where: { status: 'APPROVED', agentId }, orderBy: { decidedAt: 'desc' }, take: 10 });
  return rows.sort((a, b) => Number(b.city === city) - Number(a.city === city)).slice(0, 2);
}
