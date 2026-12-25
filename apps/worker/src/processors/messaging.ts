import { type Job, type Processor, type Queue, UnrecoverableError } from 'bullmq';
import { type AiService, BudgetExceededError } from '@appzeto/ai';
import type { PrismaClient } from '@appzeto/database';
import { JOB_PRIORITY, type WorkerEnv } from '@appzeto/shared';
import type { Logger } from 'pino';
import { ingestInbound, pollGmail, pollMailbox, replyToConversation } from '../agents/conversation';
import { processEnquiry, pullIndiaMart } from '../enquiries/enquiries';
import { draftFirstOutreach, draftFollowUp } from '../agents/outreach';
import { ChannelNotConnectedError, type ChannelProvider } from '../messaging/channels';
import { sendMessage } from '../messaging/send';
import { refreshPendingTemplates } from '../messaging/website-check';
import { draftWhatsAppFollowUp, whatsappTick } from '../messaging/whatsapp';
import { bookMeeting, cancelMeetingEvent, meetingsTick, proposeMeeting, sendReminder, writeBriefing } from '../meetings/meetings';
import type { AgentControl } from '../runtime/agent-control';
import { runAgentJob } from '../runtime/agent-job';

export interface MessagingDeps {
  prisma: PrismaClient;
  ai: AiService;
  control: AgentControl;
  log: Logger;
  env: WorkerEnv;
  channels: ChannelProvider;
  conversationQueue: Queue;
  outreachQueue: Queue;
  followUpQueue: Queue;
  qualificationQueue: Queue;
  meetingQueue: Queue;
  researchQueue?: Queue;
}

function unrecoverable(err: unknown): never {
  if (err instanceof BudgetExceededError || err instanceof ChannelNotConnectedError) throw new UnrecoverableError((err as Error).message);
  throw err;
}

/** conversation-inbound: store inbound messages (no AI), poll Gmail, and draft AI replies. */
export function createConversationProcessor(deps: MessagingDeps): Processor {
  return async (job: Job, token?: string) => {
    if (job.name === 'inbound') {
      // Deterministic and never paused: opt-outs and bounces must be processed even during an emergency stop.
      return ingestInbound(deps, job.data.webhookEventId);
    }
    if (job.name === 'gmail-poll') return pollGmail(deps);
    if (job.name === 'mailbox-poll') return pollMailbox(deps);
    // Enquiries are deterministic apart from parsing free text; a buyer waiting on a call should not wait on a pause.
    if (job.name === 'enquiry') return processEnquiry(deps, job.data.enquiryId);
    if (job.name === 'indiamart-pull') return pullIndiaMart(deps);
    if (job.name === 'reply') {
      const conv = await deps.prisma.conversation.findUnique({ where: { id: job.data.conversationId }, select: { leadId: true, lead: { select: { campaignId: true, company: { select: { name: true } } } } } });
      if (!conv) return { skipped: 'conversation deleted' };
      return runAgentJob(
        deps,
        job,
        token,
        { agent: 'CONVERSATION', task: `Replying to ${conv.lead.company.name}`, leadId: conv.leadId, campaignId: conv.lead.campaignId ?? undefined, input: job.data },
        (ctx) => replyToConversation(deps, job.data.conversationId, job.data.messageId, ctx.agentRunId),
      ).catch(unrecoverable);
    }
    throw new UnrecoverableError(`Unknown job ${job.name}`);
  };
}

/** outreach: first-email drafts and the single send path for every outbound message. */
export function createOutreachProcessor(deps: MessagingDeps): Processor {
  return async (job: Job, token?: string) => {
    if (job.name === 'draft-first') {
      const lead = await deps.prisma.lead.findUnique({ where: { id: job.data.leadId }, select: { campaignId: true, company: { select: { name: true } } } });
      if (!lead) return { skipped: 'lead deleted' };
      return runAgentJob(
        deps,
        job,
        token,
        { agent: 'CONVERSATION', task: `Drafting first email to ${lead.company.name}`, leadId: job.data.leadId, campaignId: lead.campaignId ?? undefined, input: job.data },
        (ctx) => draftFirstOutreach({ ...deps }, job.data.leadId, ctx.agentRunId, { requestedById: job.data.requestedById }),
      ).catch(unrecoverable);
    }
    if (job.name === 'send') {
      const msg = await deps.prisma.message.findUnique({ where: { id: job.data.messageId }, select: { conversation: { select: { leadId: true, channel: true, lead: { select: { campaignId: true, company: { select: { name: true } } } } } } } });
      if (!msg) return { skipped: 'message deleted' };
      // Sending is an agent action: the emergency stop holds it (DeferError/stop → delayed, not lost).
      return runAgentJob(
        deps,
        job,
        token,
        { agent: 'CONVERSATION', task: `Sending ${msg.conversation.channel.toLowerCase()} to ${msg.conversation.lead.company.name}`, leadId: msg.conversation.leadId, campaignId: msg.conversation.lead.campaignId ?? undefined, input: job.data },
        () => sendMessage(deps, job.data.messageId),
      ).catch(unrecoverable);
    }
    throw new UnrecoverableError(`Unknown job ${job.name}`);
  };
}

/** follow-up: a periodic tick finds due follow-ups; each is drafted in its own job. */
export function createFollowUpProcessor(deps: MessagingDeps): Processor {
  return async (job: Job, token?: string) => {
    if (job.name === 'tick') {
      const due = await deps.prisma.followUp.findMany({ where: { status: 'SCHEDULED', messageId: null, scheduledFor: { lte: new Date() } }, select: { id: true }, take: 50 });
      for (const f of due) await deps.followUpQueue.add('draft', { followUpId: f.id }, { jobId: `fu-${f.id}`, priority: JOB_PRIORITY.FOLLOW_UP });
      return { due: due.length };
    }
    if (job.name === 'whatsapp-tick') {
      await refreshPendingTemplates(deps.prisma, deps.env).catch((err: Error) => deps.log.warn({ err: err.message }, 'WhatsApp templates could not be checked'));
      return whatsappTick(deps);
    }
    if (job.name === 'draft') {
      const fu = await deps.prisma.followUp.findUnique({ where: { id: job.data.followUpId }, select: { leadId: true, channel: true, sequenceStep: true, lead: { select: { campaignId: true, company: { select: { name: true } } } } } });
      if (!fu) return { skipped: 'follow-up deleted' };
      return runAgentJob(
        deps,
        job,
        token,
        { agent: 'FOLLOW_UP', task: `Follow-up ${fu.sequenceStep} to ${fu.lead.company.name}`, leadId: fu.leadId, campaignId: fu.lead.campaignId ?? undefined, input: job.data },
        (ctx): Promise<unknown> => (fu.channel === 'WHATSAPP' ? draftWhatsAppFollowUp(deps, job.data.followUpId, ctx.agentRunId) : draftFollowUp(deps, job.data.followUpId, ctx.agentRunId)),
      ).catch(unrecoverable);
    }
    throw new UnrecoverableError(`Unknown job ${job.name}`);
  };
}

/** meeting: booking after an explicit pick, slot proposals, reminders, briefings, cancellations, outcome tick. */
export function createMeetingProcessor(deps: MessagingDeps & { meetingQueue: Queue }): Processor {
  const leadInfo = async (leadId: string) =>
    deps.prisma.lead.findUnique({ where: { id: leadId }, select: { campaignId: true, company: { select: { name: true } } } });
  return async (job: Job, token?: string) => {
    switch (job.name) {
      case 'book': {
        const conv = await deps.prisma.conversation.findUnique({ where: { id: job.data.conversationId }, select: { leadId: true } });
        const lead = conv && (await leadInfo(conv.leadId));
        if (!conv || !lead) return { skipped: 'conversation deleted' };
        return runAgentJob(deps, job, token, { agent: 'MEETING', task: `Booking a meeting with ${lead.company.name}`, leadId: conv.leadId, campaignId: lead.campaignId ?? undefined, input: job.data }, (ctx) =>
          bookMeeting(deps, job.data, ctx.agentRunId),
        ).catch(unrecoverable);
      }
      case 'propose': {
        const conv = await deps.prisma.conversation.findUnique({ where: { id: job.data.conversationId }, select: { leadId: true } });
        const lead = conv && (await leadInfo(conv.leadId));
        if (!conv || !lead) return { skipped: 'conversation deleted' };
        return runAgentJob(deps, job, token, { agent: 'MEETING', task: `Offering meeting times to ${lead.company.name}`, leadId: conv.leadId, input: job.data }, () =>
          proposeMeeting(deps, job.data.conversationId, { requestedById: job.data.requestedById }),
        ).catch(unrecoverable);
      }
      case 'briefing': {
        const m = await deps.prisma.meeting.findUnique({ where: { id: job.data.meetingId }, select: { leadId: true } });
        const lead = m && (await leadInfo(m.leadId));
        if (!m || !lead) return { skipped: 'meeting deleted' };
        return runAgentJob(deps, job, token, { agent: 'MEETING', task: `Briefing for ${lead.company.name}`, leadId: m.leadId, input: job.data }, (ctx) => writeBriefing(deps, job.data.meetingId, ctx.agentRunId)).catch(unrecoverable);
      }
      // Reminders and cancellations are commitments already made to the prospect: not held by the agent pause.
      case 'reminder':
        return sendReminder(deps, job.data);
      case 'cancel':
        return cancelMeetingEvent(deps, job.data);
      case 'tick':
        return meetingsTick(deps);
      default:
        throw new UnrecoverableError(`Unknown job ${job.name}`);
    }
  };
}
