import { randomUUID } from 'node:crypto';
import { Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { findSuppression, type Prisma, suppressContact } from '@appzeto/database';
import { type ApiEnv, deskFor, JOB_PRIORITY, type NormalizedInbound, normalizeEmail, PERMISSIONS, QUEUES } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { viaDesk, viaDeskOrNone } from '../common/desk';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPipe } from '../common/zod';
import { phoneList } from '../common/phones';
import { ENV } from '../config/env.module';
import { QueueService } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';

const inboxQuery = z.object({
  channel: z.enum(['EMAIL', 'WHATSAPP', 'WEBCHAT']).optional(),
  mode: z.enum(['AI', 'HUMAN', 'PAUSED']).optional(),
  status: z.enum(['OPEN', 'WAITING_PROSPECT', 'CLOSED']).optional(),
  mine: z.enum(['true', 'false']).optional(),
  /** Only conversations with a draft a person must decide on */
  toApprove: z.enum(['true', 'false']).optional(),
  leadId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().optional(),
});
const replySchema = z.object({ body: z.string().trim().min(1).max(5_000) });
const approvalsQuery = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED']).default('PENDING'),
  type: z.enum(['FIRST_OUTREACH', 'FOLLOW_UP', 'QUOTATION', 'NEGOTIATION', 'SOCIAL_DRAFT', 'MEETING', 'OTHER']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
const approveSchema = z.object({ body: z.string().trim().min(1).max(5_000).optional(), subject: z.string().trim().min(1).max(200).optional(), note: z.string().max(1_000).optional() });
const rejectSchema = z.object({ note: z.string().trim().min(3).max(1_000) });
const suppressionSchema = z.object({ kind: z.enum(['EMAIL', 'PHONE', 'DOMAIN']), value: z.string().trim().min(3).max(320), note: z.string().max(300).optional() });
const consentSchema = z.object({ status: z.enum(['GRANTED', 'WITHDRAWN']), source: z.string().trim().min(3).max(200) });
const simulateSchema = z.object({ text: z.string().min(1).max(10_000), subject: z.string().max(200).optional(), from: z.string().max(320).optional(), autoReply: z.boolean().optional() });

const MOCK_LABEL = /\[MOCK/i;

@Injectable()
export class ConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly audit: AuditLogService,
    @Inject(ENV) private readonly env: ApiEnv,
  ) {}

  private leadScope(user: AuthUser): Prisma.LeadWhereInput {
    return user.permissions.includes(PERMISSIONS.LEADS_READ_ALL) ? {} : { assignedToId: user.id };
  }

  /** Filter for a required `lead` relation; empty for people who can see every lead. */
  private viaLead(user: AuthUser) {
    return user.permissions.includes(PERMISSIONS.LEADS_READ_ALL) ? {} : { lead: { assignedToId: user.id } };
  }

  /** Approvals without a lead are visible to every approver; others follow lead visibility. */
  private approvalScope(user: AuthUser): Prisma.ApprovalWhereInput {
    return user.permissions.includes(PERMISSIONS.LEADS_READ_ALL) ? {} : { OR: [{ leadId: null }, { lead: { is: { assignedToId: user.id } } }] };
  }

  private async visibleConversation(id: string, user: AuthUser) {
    const conv = await this.prisma.db.conversation.findFirst({ where: { id, ...this.viaLead(user) }, include: { lead: { select: { id: true, aiPaused: true, company: { select: { name: true } } } } } });
    if (!conv) throw new NotFoundException('Conversation not found');
    return conv;
  }

  private sendJob(messageId: string) {
    return this.queues.get(QUEUES.OUTREACH).add('send', { messageId }, { jobId: `send-${messageId}`, priority: JOB_PRIORITY.CONVERSATION });
  }

  async inbox(q: z.infer<typeof inboxQuery>, user: AuthUser) {
    const items = await this.prisma.db.conversation.findMany({
      where: {
        ...this.viaLead(user),
        ...viaDesk(user.desk),
        ...(q.channel ? { channel: q.channel } : {}),
        ...(q.mode ? { mode: q.mode } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(q.leadId ? { leadId: q.leadId } : {}),
        ...(q.mine === 'true' ? { humanOwnerId: user.id } : {}),
        ...(q.toApprove === 'true' ? { messages: { some: { status: 'PENDING_APPROVAL' as const } } } : {}),
      },
      orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      include: {
        lead: { select: { id: true, stage: true, temperature: true, company: { select: { name: true } } } },
        contact: { select: { id: true, fullName: true, email: true, phoneE164: true, consentStatus: true } },
        humanOwner: { select: { id: true, name: true } },
        messages: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, direction: true, authorType: true, body: true, status: true, createdAt: true } },
        _count: { select: { messages: { where: { status: 'PENDING_APPROVAL' } } } },
      },
    });
    const hasMore = items.length > q.limit;
    return {
      items: items.slice(0, q.limit).map(({ messages, _count, ...c }) => ({ ...c, lastMessage: messages[0] ?? null, pendingApprovals: _count.messages })),
      nextCursor: hasMore ? items[q.limit - 1]!.id : null,
    };
  }

  async get(id: string, user: AuthUser) {
    await this.visibleConversation(id, user);
    const conv = await this.prisma.db.conversation.findUniqueOrThrow({
      where: { id },
      include: {
        lead: { select: { id: true, stage: true, temperature: true, aiPaused: true, matches: { where: { isPrimary: true }, take: 1, select: { rationale: true, offering: { select: { name: true } } } }, company: { select: { name: true, website: true, country: true, city: true, industry: true, phone: true, audits: { where: { status: 'SUCCEEDED' }, orderBy: { createdAt: 'desc' }, take: 1, select: { findings: { orderBy: { severity: 'desc' }, take: 3, select: { id: true, title: true } } } }, contacts: { where: { OR: [{ phoneE164: { not: null } }, { phone: { not: null } }] }, orderBy: { createdAt: 'asc' }, take: 10, select: { fullName: true, phone: true, phoneE164: true } } } }, facts: { where: { supersededById: null }, orderBy: { createdAt: 'desc' }, take: 20 } } },
        contact: true,
        humanOwner: { select: { id: true, name: true } },
        messages: { orderBy: { createdAt: 'asc' }, take: 200, include: { approvals: { select: { id: true, type: true, status: true, reason: true } } } },
        followUps: { orderBy: { scheduledFor: 'asc' } },
      },
    });
    const { contacts, phone, audits, ...company } = conv.lead.company;
    const { matches, ...lead } = conv.lead;
    const phones = phoneList([{ name: null, phone }, ...contacts.map((c) => ({ name: c.fullName, phone: c.phoneE164 ?? c.phone }))]);
    const stopped = phones.length ? await this.prisma.db.suppression.findMany({ where: { kind: 'PHONE', value: { in: phones.map((p) => p.number) } }, select: { value: true } }) : [];
    return {
      ...conv,
      lead: { ...lead, company, offer: matches[0] ? { name: matches[0].offering.name, why: matches[0].rationale } : null, websiteProblems: audits[0]?.findings ?? [] },
      phones: phones.map((p) => ({ ...p, doNotContact: stopped.some((s) => s.value === p.number) })),
      desks: [deskFor(conv.lead.company.country)],
    };
  }

  /** A person takes the thread: the AI stops replying until it is released. */
  async takeover(id: string, user: AuthUser) {
    const conv = await this.visibleConversation(id, user);
    if (conv.mode === 'HUMAN' && conv.humanOwnerId && conv.humanOwnerId !== user.id && !user.permissions.includes(PERMISSIONS.CONVERSATIONS_TAKEOVER)) {
      throw new ConflictException('Another person handles this conversation');
    }
    await this.prisma.db.conversation.update({ where: { id }, data: { mode: 'HUMAN', humanOwnerId: user.id } });
    await this.audit.record({ actorUserId: user.id, action: 'conversation.takeover', entityType: 'Conversation', entityId: id, metadata: { previousMode: conv.mode, previousOwner: conv.humanOwnerId } });
    return { mode: 'HUMAN', humanOwnerId: user.id };
  }

  async release(id: string, user: AuthUser) {
    const conv = await this.visibleConversation(id, user);
    if (conv.humanOwnerId && conv.humanOwnerId !== user.id && !user.permissions.includes(PERMISSIONS.CONVERSATIONS_TAKEOVER)) throw new ForbiddenException('Only the owner can hand this conversation back');
    if (conv.status === 'CLOSED') throw new ConflictException('Conversation is closed');
    await this.prisma.db.conversation.update({ where: { id }, data: { mode: 'AI', humanOwnerId: null } });
    await this.audit.record({ actorUserId: user.id, action: 'conversation.release_to_ai', entityType: 'Conversation', entityId: id });
    return { mode: 'AI' };
  }

  async pause(id: string, user: AuthUser) {
    await this.visibleConversation(id, user);
    await this.prisma.db.conversation.update({ where: { id }, data: { mode: 'PAUSED' } });
    await this.audit.record({ actorUserId: user.id, action: 'conversation.pause', entityType: 'Conversation', entityId: id });
    return { mode: 'PAUSED' };
  }

  /** A person replies. Sending implies taking over, so the AI cannot answer at the same time. */
  async humanReply(id: string, body: string, user: AuthUser) {
    const conv = await this.visibleConversation(id, user);
    if (conv.mode === 'HUMAN' && conv.humanOwnerId && conv.humanOwnerId !== user.id) throw new ConflictException('Another person handles this conversation; take over first');
    if (conv.mode === 'PAUSED' || conv.status === 'CLOSED') throw new ConflictException(`Conversation is ${conv.mode === 'PAUSED' ? 'paused' : 'closed'}`);
    const message = await this.prisma.db.$transaction(async (tx) => {
      await tx.conversation.update({ where: { id }, data: { mode: 'HUMAN', humanOwnerId: user.id } });
      // Pending AI drafts are superseded by the person's message.
      const drafts = await tx.message.findMany({ where: { conversationId: id, authorType: 'AI', status: { in: ['PENDING_APPROVAL', 'DRAFT'] } }, select: { id: true } });
      if (drafts.length) {
        await tx.message.updateMany({ where: { id: { in: drafts.map((d) => d.id) } }, data: { status: 'REJECTED', error: 'Superseded by a human reply' } });
        await tx.approval.updateMany({ where: { messageId: { in: drafts.map((d) => d.id) }, status: 'PENDING' }, data: { status: 'CANCELLED', decidedAt: new Date(), decisionNote: 'Superseded by a human reply' } });
      }
      return tx.message.create({
        data: { conversationId: id, direction: 'OUTBOUND', authorType: 'HUMAN', body, status: 'QUEUED', idempotencyKey: `human-${randomUUID()}`, meta: { kind: 'human', authorUserId: user.id } },
      });
    });
    await this.sendJob(message.id);
    await this.audit.record({ actorUserId: user.id, action: 'conversation.human_reply', entityType: 'Message', entityId: message.id, metadata: { conversationId: id } });
    return message;
  }

  async startOutreach(leadId: string, user: AuthUser) {
    const lead = await this.prisma.db.lead.findFirst({ where: { id: leadId, ...this.leadScope(user) }, select: { id: true } });
    if (!lead) throw new NotFoundException('Lead not found');
    await this.queues.get(QUEUES.OUTREACH).add('draft-first', { leadId, requestedById: user.id }, { jobId: `first-${leadId}-${Date.now()}`, priority: JOB_PRIORITY.OUTREACH });
    await this.audit.record({ actorUserId: user.id, action: 'lead.outreach_requested', entityType: 'Lead', entityId: leadId });
    return { queued: true, note: 'A draft is written; first emails need approval by default.' };
  }

  /* ───────────── Approvals ───────────── */

  async approvals(q: z.infer<typeof approvalsQuery>, user: AuthUser) {
    return this.prisma.db.approval.findMany({
      where: { status: q.status, ...(q.type ? { type: q.type } : {}), ...this.approvalScope(user), ...viaDeskOrNone(user.desk) },
      orderBy: { createdAt: q.status === 'PENDING' ? 'asc' : 'desc' },
      take: q.limit,
      include: {
        lead: { select: { id: true, stage: true, temperature: true, company: { select: { name: true } } } },
        message: { select: { id: true, body: true, status: true, conversation: { select: { id: true, channel: true, subject: true, contact: { select: { fullName: true, email: true, phoneE164: true } } } } } },
        decidedBy: { select: { id: true, name: true } },
      },
    });
  }

  private async pendingApproval(id: string, user: AuthUser) {
    const a = await this.prisma.db.approval.findFirst({
      where: { id, ...this.approvalScope(user) },
      include: { message: { include: { conversation: { select: { id: true, subject: true } } } } },
    });
    if (!a) throw new NotFoundException('Approval not found');
    if (a.status !== 'PENDING') throw new ConflictException(`Approval is already ${a.status}`);
    if (a.expiresAt && a.expiresAt < new Date()) {
      await this.prisma.db.approval.update({ where: { id }, data: { status: 'EXPIRED' } });
      throw new ConflictException('Approval has expired');
    }
    return a;
  }

  async approve(id: string, input: z.infer<typeof approveSchema>, user: AuthUser) {
    const a = await this.pendingApproval(id, user);
    if (a.type === 'MEETING') return this.approveMeeting(a, input.note, user);
    if (!a.message) throw new ConflictException('This approval has no message to send');
    const body = input.body ?? a.message.body;
    const subject = input.subject ?? a.message.conversation.subject ?? '';
    // Mock text is labelled and must be rewritten by a person before anything is sent.
    if (MOCK_LABEL.test(body) || (a.type === 'FIRST_OUTREACH' && MOCK_LABEL.test(subject))) {
      throw new ConflictException('Remove the [MOCK] text (edit the message) before approving');
    }
    const meta = { ...((a.message.meta ?? {}) as Record<string, unknown>), approvedById: user.id, ...(input.body && input.body !== a.message.body ? { editedByHuman: true, originalBody: a.message.body } : {}) };
    await this.prisma.db.$transaction(async (tx) => {
      const claimed = await tx.approval.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'APPROVED', decidedById: user.id, decidedAt: new Date(), decisionNote: input.note } });
      if (claimed.count === 0) throw new ConflictException('Approval was decided by someone else');
      await tx.message.update({ where: { id: a.message!.id }, data: { body, status: 'QUEUED', meta: meta as Prisma.InputJsonValue } });
      if (input.subject) await tx.conversation.update({ where: { id: a.message!.conversationId }, data: { subject: input.subject } });
      await tx.followUp.updateMany({ where: { messageId: a.message!.id, status: 'PENDING_APPROVAL' }, data: { status: 'SCHEDULED' } });
    });
    await this.sendJob(a.message.id);
    await this.audit.record({ actorUserId: user.id, action: 'approval.approve', entityType: 'Approval', entityId: id, metadata: { type: a.type, messageId: a.message.id, edited: Boolean(input.body && input.body !== a.message.body) } });
    return { approved: true, messageId: a.message.id };
  }

  /** The prospect already picked the slot; a person approves the booking itself. */
  private async approveMeeting(a: { id: string; payload: Prisma.JsonValue }, note: string | undefined, user: AuthUser) {
    const p = a.payload as { meetingId?: string; conversationId?: string; proposalMessageId?: string; slotIndex?: number; confirmationMessageId?: string };
    if (!p.meetingId || !p.conversationId || !p.proposalMessageId || p.slotIndex === undefined || !p.confirmationMessageId) throw new ConflictException('Malformed meeting approval');
    const claimed = await this.prisma.db.approval.updateMany({ where: { id: a.id, status: 'PENDING' }, data: { status: 'APPROVED', decidedById: user.id, decidedAt: new Date(), decisionNote: note } });
    if (claimed.count === 0) throw new ConflictException('Approval was decided by someone else');
    await this.queues.get(QUEUES.MEETING).add(
      'book',
      { conversationId: p.conversationId, proposalMessageId: p.proposalMessageId, slotIndex: p.slotIndex, confirmationMessageId: p.confirmationMessageId, approvedById: user.id },
      { jobId: `book-approved-${a.id}`, priority: JOB_PRIORITY.MEETING },
    );
    await this.audit.record({ actorUserId: user.id, action: 'approval.approve', entityType: 'Approval', entityId: a.id, metadata: { type: 'MEETING', meetingId: p.meetingId } });
    return { approved: true, meetingId: p.meetingId };
  }

  async reject(id: string, note: string, user: AuthUser) {
    const a = await this.pendingApproval(id, user);
    const meetingId = a.type === 'MEETING' ? (a.payload as { meetingId?: string }).meetingId : undefined;
    if (meetingId) await this.prisma.db.meeting.updateMany({ where: { id: meetingId, status: 'PROPOSED' }, data: { status: 'CANCELLED', cancelledReason: `Booking rejected: ${note}`.slice(0, 500) } });
    await this.prisma.db.$transaction(async (tx) => {
      const claimed = await tx.approval.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'REJECTED', decidedById: user.id, decidedAt: new Date(), decisionNote: note } });
      if (claimed.count === 0) throw new ConflictException('Approval was decided by someone else');
      if (a.messageId) {
        await tx.message.update({ where: { id: a.messageId }, data: { status: 'REJECTED', error: `Rejected: ${note}`.slice(0, 500) } });
        await tx.followUp.updateMany({ where: { messageId: a.messageId }, data: { status: 'SKIPPED', skipReason: `Draft rejected: ${note}`.slice(0, 300) } });
      }
    });
    await this.audit.record({ actorUserId: user.id, action: 'approval.reject', entityType: 'Approval', entityId: id, metadata: { type: a.type, note } });
    return { rejected: true };
  }

  /* ───────────── Follow-ups, suppressions, consent ───────────── */

  async followUps(leadId: string, user: AuthUser) {
    const lead = await this.prisma.db.lead.findFirst({ where: { id: leadId, ...this.leadScope(user) }, select: { id: true } });
    if (!lead) throw new NotFoundException('Lead not found');
    return this.prisma.db.followUp.findMany({ where: { leadId }, orderBy: { scheduledFor: 'asc' } });
  }

  async cancelFollowUp(id: string, user: AuthUser) {
    const fu = await this.prisma.db.followUp.findFirst({ where: { id, ...this.viaLead(user) } });
    if (!fu) throw new NotFoundException('Follow-up not found');
    if (!['SCHEDULED', 'PENDING_APPROVAL'].includes(fu.status)) throw new ConflictException(`Follow-up is ${fu.status}`);
    await this.prisma.db.followUp.update({ where: { id }, data: { status: 'CANCELLED', skipReason: 'Cancelled by a person' } });
    if (fu.messageId) await this.prisma.db.message.updateMany({ where: { id: fu.messageId, status: { in: ['PENDING_APPROVAL', 'QUEUED', 'DRAFT'] } }, data: { status: 'REJECTED', error: 'Follow-up cancelled' } });
    await this.audit.record({ actorUserId: user.id, action: 'follow_up.cancel', entityType: 'FollowUp', entityId: id });
    return { cancelled: true };
  }

  suppressions(q: { search?: string }) {
    return this.prisma.db.suppression.findMany({ where: q.search ? { value: { contains: q.search.toLowerCase() } } : {}, orderBy: { createdAt: 'desc' }, take: 200 });
  }

  async addSuppression(input: z.infer<typeof suppressionSchema>, user: AuthUser) {
    const value = input.kind === 'EMAIL' ? normalizeEmail(input.value) : input.kind === 'DOMAIN' ? input.value.toLowerCase().replace(/^www\./, '') : input.value.replace(/[^\d+]/g, '');
    if (!value) throw new ConflictException('Invalid value');
    const result = await suppressContact(this.prisma.db, input.kind === 'EMAIL' ? { email: value } : input.kind === 'PHONE' ? { phoneE164: value } : { domain: value }, 'MANUAL', `${user.email}${input.note ? `: ${input.note}` : ''}`);
    await this.audit.record({ actorUserId: user.id, action: 'compliance.suppress_manual', entityType: 'Suppression', metadata: { kind: input.kind, value } });
    return result;
  }

  /** Only manual entries can be removed; opt-outs, unsubscribes and bounces are permanent. */
  async removeSuppression(id: string, user: AuthUser) {
    const s = await this.prisma.db.suppression.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('Suppression not found');
    if (s.reason !== 'MANUAL') throw new ForbiddenException(`A ${s.reason} suppression cannot be removed: the person asked not to be contacted`);
    await this.prisma.db.suppression.delete({ where: { id } });
    await this.audit.record({ actorUserId: user.id, action: 'compliance.unsuppress', entityType: 'Suppression', entityId: id, metadata: { kind: s.kind, value: s.value } });
    return { removed: true };
  }

  /** Records WhatsApp/marketing opt-in collected outside the platform (form, call), with its source. */
  async setConsent(contactId: string, input: z.infer<typeof consentSchema>, user: AuthUser) {
    const contact = await this.prisma.db.contact.findFirst({ where: { id: contactId, company: { leads: { some: this.leadScope(user) } } } });
    if (!contact) throw new NotFoundException('Contact not found');
    if (input.status === 'GRANTED') {
      const s = await findSuppression(this.prisma.db, { email: contact.email, phoneE164: contact.phoneE164 });
      if (s) throw new ConflictException(`Contact is suppressed (${s.reason}); consent cannot be recorded`);
      await this.prisma.db.contact.update({ where: { id: contactId }, data: { consentStatus: 'GRANTED', consentSource: `${input.source} (recorded by ${user.email})`.slice(0, 200), consentAt: new Date() } });
    } else {
      await suppressContact(this.prisma.db, { email: contact.email, phoneE164: contact.phoneE164 }, 'MANUAL', `consent withdrawn: ${input.source}`);
    }
    await this.audit.record({ actorUserId: user.id, action: `contact.consent_${input.status.toLowerCase()}`, entityType: 'Contact', entityId: contactId, metadata: { source: input.source } });
    return { consentStatus: input.status };
  }

  /** DEVELOPMENT ONLY: simulates a prospect reply in a conversation, through the normal inbound path. */
  async simulateInbound(id: string, input: z.infer<typeof simulateSchema>, user: AuthUser) {
    if (this.env.NODE_ENV === 'production') throw new NotFoundException();
    const conv = await this.prisma.db.conversation.findFirst({ where: { id, ...this.viaLead(user) }, include: { contact: true } });
    if (!conv) throw new NotFoundException('Conversation not found');
    if (conv.channel === 'WEBCHAT') throw new ConflictException('Use the chat window itself to test a website chat');
    const externalId = `mock-${randomUUID()}`;
    const lastOut = await this.prisma.db.message.findFirst({ where: { conversationId: id, direction: 'OUTBOUND', status: { in: ['SENT', 'DELIVERED', 'READ'] } }, orderBy: { createdAt: 'desc' } });
    const ourId = (lastOut?.meta as { rfcMessageId?: string } | null)?.rfcMessageId ?? null;
    const payload: NormalizedInbound = {
      channel: conv.channel === 'WHATSAPP' ? 'WHATSAPP' : 'EMAIL',
      externalId,
      threadId: conv.externalThreadId,
      from: input.from ?? (conv.channel === 'WHATSAPP' ? conv.contact?.phoneE164 : conv.contact?.email) ?? 'unknown@example.invalid',
      fromName: conv.contact?.fullName ?? null,
      subject: input.subject ?? (conv.subject ? `Re: ${conv.subject}` : null),
      text: input.text,
      rfcMessageId: `<${externalId}@prospect.invalid>`,
      references: ourId ? [ourId] : [],
      headers: input.autoReply ? { 'auto-submitted': 'auto-replied' } : {},
      receivedAt: new Date().toISOString(),
      isMock: true,
    };
    const ev = await this.prisma.db.webhookEvent.create({
      data: { provider: conv.channel === 'WHATSAPP' ? 'WHATSAPP' : 'GOOGLE_WORKSPACE', externalId, eventType: 'mock.inbound', signatureValid: true, payload: payload as unknown as Prisma.InputJsonValue },
    });
    await this.queues.get(QUEUES.CONVERSATION_INBOUND).add('inbound', { webhookEventId: ev.id }, { jobId: `inbound-${ev.id}`, priority: JOB_PRIORITY.CONVERSATION });
    return { webhookEventId: ev.id, mock: true };
  }
}

@Controller()
export class ConversationsController {
  constructor(private readonly service: ConversationsService) {}

  @Get('conversations')
  @RequirePermissions(PERMISSIONS.CONVERSATIONS_READ)
  inbox(@Query(new ZodPipe(inboxQuery)) q: z.infer<typeof inboxQuery>, @CurrentUser() user: AuthUser) {
    return this.service.inbox(q, user);
  }

  @Get('conversations/:id')
  @RequirePermissions(PERMISSIONS.CONVERSATIONS_READ)
  get(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.get(id, user);
  }

  @Post('conversations/:id/takeover')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CONVERSATIONS_REPLY)
  takeover(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.takeover(id, user);
  }

  @Post('conversations/:id/release')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CONVERSATIONS_REPLY)
  release(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.release(id, user);
  }

  @Post('conversations/:id/pause')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CONVERSATIONS_REPLY)
  pause(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.pause(id, user);
  }

  @Post('conversations/:id/messages')
  @RequirePermissions(PERMISSIONS.CONVERSATIONS_REPLY)
  reply(@Param('id') id: string, @Body(new ZodPipe(replySchema)) body: z.infer<typeof replySchema>, @CurrentUser() user: AuthUser) {
    return this.service.humanReply(id, body.body, user);
  }

  @Post('leads/:id/outreach')
  @HttpCode(202)
  @RequirePermissions(PERMISSIONS.CONVERSATIONS_REPLY)
  outreach(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.startOutreach(id, user);
  }

  @Get('approvals')
  @RequirePermissions(PERMISSIONS.APPROVALS_DECIDE)
  approvals(@Query(new ZodPipe(approvalsQuery)) q: z.infer<typeof approvalsQuery>, @CurrentUser() user: AuthUser) {
    return this.service.approvals(q, user);
  }

  @Post('approvals/:id/approve')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.APPROVALS_DECIDE)
  approve(@Param('id') id: string, @Body(new ZodPipe(approveSchema)) body: z.infer<typeof approveSchema>, @CurrentUser() user: AuthUser) {
    return this.service.approve(id, body, user);
  }

  @Post('approvals/:id/reject')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.APPROVALS_DECIDE)
  reject(@Param('id') id: string, @Body(new ZodPipe(rejectSchema)) body: z.infer<typeof rejectSchema>, @CurrentUser() user: AuthUser) {
    return this.service.reject(id, body.note, user);
  }

  @Get('leads/:id/follow-ups')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  followUps(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.followUps(id, user);
  }

  @Post('follow-ups/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CONVERSATIONS_REPLY)
  cancelFollowUp(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.cancelFollowUp(id, user);
  }

  @Get('suppressions')
  @RequirePermissions(PERMISSIONS.COMPLIANCE_MANAGE)
  suppressions(@Query('search') search?: string) {
    return this.service.suppressions({ search });
  }

  @Post('suppressions')
  @RequirePermissions(PERMISSIONS.COMPLIANCE_MANAGE)
  addSuppression(@Body(new ZodPipe(suppressionSchema)) body: z.infer<typeof suppressionSchema>, @CurrentUser() user: AuthUser) {
    return this.service.addSuppression(body, user);
  }

  @Delete('suppressions/:id')
  @RequirePermissions(PERMISSIONS.COMPLIANCE_MANAGE)
  removeSuppression(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.service.removeSuppression(id, user);
  }

  @Put('contacts/:id/consent')
  @RequirePermissions(PERMISSIONS.LEADS_WRITE)
  consent(@Param('id') id: string, @Body(new ZodPipe(consentSchema)) body: z.infer<typeof consentSchema>, @CurrentUser() user: AuthUser) {
    return this.service.setConsent(id, body, user);
  }

  @Post('dev/conversations/:id/simulate-inbound')
  @HttpCode(202)
  @RequirePermissions(PERMISSIONS.CONVERSATIONS_REPLY)
  simulate(@Param('id') id: string, @Body(new ZodPipe(simulateSchema)) body: z.infer<typeof simulateSchema>, @CurrentUser() user: AuthUser) {
    return this.service.simulateInbound(id, body, user);
  }
}

@Module({ controllers: [ConversationsController], providers: [ConversationsService] })
export class ConversationsModule {}
