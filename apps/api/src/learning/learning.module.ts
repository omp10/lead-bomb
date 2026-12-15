import { BadRequestException, Body, Controller, Get, Injectable, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { deskSql, deskWhere, Prisma, testResults } from '@appzeto/database';
import { type Desk, DESKS, openerSegment, PERMISSIONS } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPipe } from '../common/zod';
import { PrismaService } from '../infra/prisma.service';
import { KnowledgeModule, KnowledgeService } from '../knowledge/knowledge.module';

/**
 * The training loop as people see it: "Teach me" questions, example conversations to approve,
 * opener tests, and the salesperson's Today screen. A person approves every new piece of knowledge.
 */

const answerSchema = z.object({ answer: z.string().trim().min(2).max(4_000), offeringId: z.string().max(40).nullish() });
const decideSchema = z.object({ note: z.string().trim().max(500).nullish() });
const openerSchema = z.object({ agentKey: z.string().max(40), city: z.string().trim().max(80).nullish(), angle: z.string().trim().min(10).max(600) });
const todayQuery = z.object({ desk: z.enum(DESKS).optional() });
const statusQuery = z.object({ status: z.string().max(20).optional() });

@Injectable()
export class LearningService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly knowledge: KnowledgeService,
    private readonly audit: AuditLogService,
  ) {}

  /* ── Teach me ── */

  teach(status = 'OPEN') {
    return this.prisma.db.teachQuestion.findMany({
      where: { status: status as never },
      orderBy: status === 'OPEN' ? [{ timesAsked: 'desc' }, { updatedAt: 'desc' }] : [{ answeredAt: 'desc' }],
      take: 100,
      include: { lead: { select: { id: true, company: { select: { name: true, city: true } } } } },
    });
  }

  async answer(id: string, input: z.infer<typeof answerSchema>, user: AuthUser) {
    const q = await this.prisma.db.teachQuestion.findUnique({ where: { id } });
    if (!q) throw new NotFoundException('Question not found');
    if (q.status !== 'OPEN') throw new BadRequestException('This question was already handled');
    // The answer becomes approved FAQ knowledge: every agent can quote it from now on.
    const doc = await this.knowledge.createFromText(
      { title: q.question.slice(0, 200), kind: 'FAQ', content: `Question: ${q.question}\n\nAnswer: ${input.answer}`, offeringId: input.offeringId ?? null, isApproved: true } as never,
      user.id,
    );
    await this.prisma.db.teachQuestion.update({ where: { id }, data: { status: 'ANSWERED', answer: input.answer, knowledgeDocumentId: doc.id, answeredById: user.id, answeredAt: new Date() } });
    await this.audit.record({ actorUserId: user.id, action: 'learning.answer', entityType: 'TeachQuestion', entityId: id, metadata: { knowledgeDocumentId: doc.id } });
    return { answered: true, knowledgeDocumentId: doc.id };
  }

  async dismiss(id: string, user: AuthUser) {
    const q = await this.prisma.db.teachQuestion.findUnique({ where: { id } });
    if (!q) throw new NotFoundException('Question not found');
    await this.prisma.db.teachQuestion.update({ where: { id }, data: { status: 'DISMISSED', answeredById: user.id, answeredAt: new Date() } });
    await this.audit.record({ actorUserId: user.id, action: 'learning.dismiss', entityType: 'TeachQuestion', entityId: id });
    return { dismissed: true };
  }

  /* ── Example conversations ── */

  examples(status = 'SUGGESTED') {
    return this.prisma.db.conversationExample.findMany({
      where: { status: status as never },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { agent: { select: { key: true, name: true } } },
    });
  }

  async decideExample(id: string, approve: boolean, note: string | null | undefined, user: AuthUser) {
    const e = await this.prisma.db.conversationExample.findUnique({ where: { id } });
    if (!e) throw new NotFoundException('Example not found');
    await this.prisma.db.conversationExample.update({ where: { id }, data: { status: approve ? 'APPROVED' : 'REJECTED', note: note ?? e.note, decidedById: user.id, decidedAt: new Date() } });
    await this.audit.record({ actorUserId: user.id, action: approve ? 'learning.example_approve' : 'learning.example_reject', entityType: 'ConversationExample', entityId: id });
    return { status: approve ? 'APPROVED' : 'REJECTED' };
  }

  /* ── Opener tests ── */

  async openers() {
    const variants = await this.prisma.db.openerVariant.findMany({ orderBy: [{ agentId: 'asc' }, { segment: 'asc' }, { createdAt: 'asc' }], include: { agent: { select: { key: true, name: true } } } });
    if (!variants.length) return [];
    const rows = await this.prisma.db.$queryRaw<{ id: string; sent: bigint; replies: bigint; meetings: bigint }[]>`
      SELECT v.id,
        COUNT(l.id) FILTER (WHERE l."lastContactedAt" IS NOT NULL) AS sent,
        COUNT(l.id) FILTER (WHERE EXISTS (SELECT 1 FROM "Conversation" c JOIN "Message" m ON m."conversationId" = c.id
          WHERE c."leadId" = l.id AND m.direction = 'INBOUND' AND m."authorType" = 'PROSPECT')) AS replies,
        COUNT(l.id) FILTER (WHERE EXISTS (SELECT 1 FROM "Meeting" mt WHERE mt."leadId" = l.id AND mt.status IN ('CONFIRMED','RESCHEDULED','COMPLETED'))) AS meetings
      FROM "OpenerVariant" v LEFT JOIN "Lead" l ON l."openerVariantId" = v.id GROUP BY v.id`;
    const stats = new Map(rows.map((r) => [r.id, { sent: Number(r.sent), replies: Number(r.replies), meetings: Number(r.meetings) }]));
    return variants.map((v) => ({ ...v, ...(stats.get(v.id) ?? { sent: 0, replies: 0, meetings: 0 }) }));
  }

  async addOpener(input: z.infer<typeof openerSchema>, user: AuthUser) {
    const agent = await this.prisma.db.salesAgent.findUnique({ where: { key: input.agentKey } });
    if (!agent) throw new NotFoundException('Agent not found');
    const segment = openerSegment(input.city);
    const live = await this.prisma.db.openerVariant.count({ where: { agentId: agent.id, segment, status: { in: ['ACTIVE', 'WINNER'] } } });
    if (live >= 2) throw new BadRequestException('This area already tests two openers. Retire one first.');
    const v = await this.prisma.db.openerVariant.create({ data: { agentId: agent.id, segment, angle: input.angle, origin: 'person' } });
    await this.audit.record({ actorUserId: user.id, action: 'learning.opener_add', entityType: 'OpenerVariant', entityId: v.id });
    return v;
  }

  async retireOpener(id: string, user: AuthUser) {
    const v = await this.prisma.db.openerVariant.findUnique({ where: { id } });
    if (!v) throw new NotFoundException('Opener not found');
    await this.prisma.db.openerVariant.update({ where: { id }, data: { status: 'RETIRED', decidedAt: new Date() } });
    await this.audit.record({ actorUserId: user.id, action: 'learning.opener_retire', entityType: 'OpenerVariant', entityId: id });
    return { retired: true };
  }

  /* ── Today: what a salesperson should do now ── */

  /** Send-time and demo tests with their results. */
  async tests() {
    const db = this.prisma.db;
    const [variants, results, assets] = await Promise.all([
      db.testVariant.findMany({ orderBy: [{ kind: 'asc' }, { segment: 'asc' }, { createdAt: 'asc' }] }),
      testResults(db),
      db.demoAsset.findMany({ select: { id: true, title: true } }),
    ]);
    const title = new Map(assets.map((a) => [a.id, a.title]));
    return variants.map((v) => {
      const r = results.get(v.id);
      const [agent, , offerings, demoKind] = v.segment.split('|');
      return {
        id: v.id, kind: v.kind, status: v.status,
        group: v.kind === 'DEMO' ? { agent, offerings, demoKind } : { market: v.segment },
        label: v.kind === 'DEMO' ? (title.get(v.value) ?? 'Deleted demo') : `${v.value.replace('-', ':00 to ')}:00`,
        sent: r?.sent ?? 0, wins: r?.replies ?? 0, meetings: r?.meetings ?? 0,
      };
    });
  }

  async today(user: AuthUser, desk?: Desk) {
    const db = this.prisma.db;
    const all = user.permissions.includes(PERMISSIONS.LEADS_READ_ALL);
    const leadScope: Prisma.LeadWhereInput = { ...(all ? {} : { assignedToId: user.id }), ...(desk ? deskWhere(desk) : {}) };
    const everything = all && !desk;
    const viaLead = everything ? {} : { lead: leadScope };
    const start = new Date(Date.now() - 16 * 3_600_000); // "today" in India: the last 16 hours is close enough for a status line
    const dayEnd = new Date(Date.now() + 24 * 3_600_000);
    const [hot, meetings, approvals, waiting, agents, teach, examples, enquiries] = await Promise.all([
      db.lead.findMany({
        where: { ...leadScope, OR: [{ temperature: { in: ['HOT', 'WARM'] } }, { ultraHotAt: { gte: new Date(Date.now() - 72 * 3_600_000) } }], stage: { notIn: ['LOST', 'DISQUALIFIED', 'CONVERTED', 'MEETING_BOOKED'] } },
        // Prospects who just said they want to buy come first, then by temperature and score.
        orderBy: [{ ultraHotAt: { sort: 'desc', nulls: 'last' } }, { temperature: 'asc' }, { totalScore: 'desc' }, { updatedAt: 'desc' }],
        take: 10,
        select: {
          id: true, temperature: true, totalScore: true, qualificationReason: true, lastContactedAt: true, ultraHotAt: true, ultraHotReason: true,
          company: { select: { name: true, city: true, phone: true, country: true } },
          campaign: { select: { agent: { select: { name: true } } } },
          demoLinks: { where: { opens: { gt: 0 } }, select: { opens: true, lastOpenedAt: true, asset: { select: { title: true } } }, take: 2, orderBy: { lastOpenedAt: 'desc' } },
          conversations: { select: { id: true }, orderBy: { lastMessageAt: { sort: 'desc', nulls: 'last' } }, take: 1 },
        },
      }),
      db.meeting.findMany({
        where: { ...viaLead, status: { in: ['CONFIRMED', 'RESCHEDULED'] }, endsAt: { gte: new Date() }, startsAt: { lte: dayEnd } },
        orderBy: { startsAt: 'asc' },
        take: 8,
        select: { id: true, startsAt: true, meetLink: true, lead: { select: { id: true, company: { select: { name: true } } } } },
      }),
      user.permissions.includes(PERMISSIONS.APPROVALS_DECIDE)
        ? db.approval.findMany({
            where: { status: 'PENDING', ...(everything ? {} : desk === 'india' ? { OR: [{ lead: { is: leadScope } }, { leadId: null }] } : { lead: { is: leadScope } }) },
            orderBy: { createdAt: 'asc' },
            take: 8,
            select: { id: true, type: true, reason: true, createdAt: true, lead: { select: { id: true, company: { select: { name: true } } } }, message: { select: { conversationId: true, body: true } } },
          })
        : Promise.resolve([]),
      db.conversation.count({ where: { ...viaLead, mode: 'HUMAN', status: { not: 'CLOSED' } } }),
      db.salesAgent.findMany({ orderBy: { sortOrder: 'asc' }, select: { id: true, key: true, name: true, enabledIndia: true, enabledInternational: true } }),
      db.teachQuestion.count({ where: { status: 'OPEN' } }),
      db.conversationExample.count({ where: { status: 'SUGGESTED' } }),
      // Buyers who contacted us in the last two days: they usually ask several companies, so speed wins.
      db.enquiry.findMany({
        where: { status: 'PROCESSED', createdAt: { gte: new Date(Date.now() - 48 * 3_600_000) }, lead: { is: { ...leadScope, lastContactedAt: null, stage: { notIn: ['LOST', 'DISQUALIFIED'] } } } },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { id: true, source: true, name: true, phone: true, product: true, city: true, createdAt: true, lead: { select: { id: true, company: { select: { name: true } } } } },
      }),
    ]);
    const onlyDesk = desk ? Prisma.sql`AND ${deskSql(desk)}` : Prisma.empty;
    const lines = await db.$queryRaw<{ agentId: string; found: bigint; sent: bigint; replies: bigint }[]>`
      SELECT a.id AS "agentId",
        (SELECT COUNT(*) FROM "Lead" l JOIN "Company" co ON co.id = l."companyId" JOIN "Campaign" c ON c.id = l."campaignId" WHERE c."agentId" = a.id AND l."discoveredAt" >= ${start} ${onlyDesk}) AS found,
        (SELECT COUNT(*) FROM "Message" m JOIN "Conversation" cv ON cv.id = m."conversationId" JOIN "Lead" l ON l.id = cv."leadId" JOIN "Company" co ON co.id = l."companyId" JOIN "Campaign" c ON c.id = l."campaignId"
          WHERE c."agentId" = a.id AND m.direction = 'OUTBOUND' AND m."sentAt" >= ${start} ${onlyDesk}) AS sent,
        (SELECT COUNT(*) FROM "Message" m JOIN "Conversation" cv ON cv.id = m."conversationId" JOIN "Lead" l ON l.id = cv."leadId" JOIN "Company" co ON co.id = l."companyId" JOIN "Campaign" c ON c.id = l."campaignId"
          WHERE c."agentId" = a.id AND m.direction = 'INBOUND' AND m."authorType" = 'PROSPECT' AND m."createdAt" >= ${start} ${onlyDesk}) AS replies
      FROM "SalesAgent" a`;
    const byAgent = new Map(lines.map((l) => [l.agentId, { found: Number(l.found), sent: Number(l.sent), replies: Number(l.replies) }]));
    return {
      hotLeads: hot,
      enquiries,
      meetings,
      approvals,
      takenOver: waiting,
      agents: agents.map((a) => ({ ...a, ...(byAgent.get(a.id) ?? { found: 0, sent: 0, replies: 0 }) })),
      teachOpen: teach,
      examplesSuggested: examples,
    };
  }
}

@Controller()
export class LearningController {
  constructor(private readonly learning: LearningService) {}

  @Get('today')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  today(@Query(new ZodPipe(todayQuery)) q: z.infer<typeof todayQuery>, @CurrentUser() user: AuthUser) {
    return this.learning.today(user, user.desk ?? q.desk);
  }

  @Get('tests')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_READ)
  tests() {
    return this.learning.tests();
  }

  @Get('teach')
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_READ)
  teach(@Query(new ZodPipe(statusQuery)) q: z.infer<typeof statusQuery>) {
    return this.learning.teach(q.status === 'ANSWERED' ? 'ANSWERED' : 'OPEN');
  }

  @Post('teach/:id/answer')
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_MANAGE)
  answer(@Param('id') id: string, @Body(new ZodPipe(answerSchema)) body: z.infer<typeof answerSchema>, @CurrentUser() user: AuthUser) {
    return this.learning.answer(id, body, user);
  }

  @Post('teach/:id/dismiss')
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_MANAGE)
  dismiss(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.learning.dismiss(id, user);
  }

  @Get('examples')
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_READ)
  examples(@Query(new ZodPipe(statusQuery)) q: z.infer<typeof statusQuery>) {
    return this.learning.examples(q.status === 'APPROVED' ? 'APPROVED' : 'SUGGESTED');
  }

  @Post('examples/:id/approve')
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_MANAGE)
  approve(@Param('id') id: string, @Body(new ZodPipe(decideSchema)) body: z.infer<typeof decideSchema>, @CurrentUser() user: AuthUser) {
    return this.learning.decideExample(id, true, body.note, user);
  }

  @Post('examples/:id/reject')
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_MANAGE)
  reject(@Param('id') id: string, @Body(new ZodPipe(decideSchema)) body: z.infer<typeof decideSchema>, @CurrentUser() user: AuthUser) {
    return this.learning.decideExample(id, false, body.note, user);
  }

  @Get('openers')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_READ)
  openers() {
    return this.learning.openers();
  }

  @Post('openers')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  addOpener(@Body(new ZodPipe(openerSchema)) body: z.infer<typeof openerSchema>, @CurrentUser() user: AuthUser) {
    return this.learning.addOpener(body, user);
  }

  @Post('openers/:id/retire')
  @RequirePermissions(PERMISSIONS.CAMPAIGNS_MANAGE)
  retire(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.learning.retireOpener(id, user);
  }
}

@Module({ imports: [KnowledgeModule], controllers: [LearningController], providers: [LearningService] })
export class LearningModule {}
