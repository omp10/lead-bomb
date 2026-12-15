import type { AiService } from '@appzeto/ai';
import { suggestExample } from '../learning/learning';
import { UNTRUSTED_CONTENT_POLICY, wrapUntrusted } from '@appzeto/ai';
import { emitEvent, notifyLeadOwners, type Prisma, type PrismaClient } from '@appzeto/database';
import { ChannelError } from '@appzeto/integrations';
import { formatSlot, formatSlotList, generateSlots, type Interval, isValidTimeZone, JOB_PRIORITY, type MeetingsConfig, overlaps, renderTitle } from '@appzeto/shared';
import type { Queue } from 'bullmq';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { ChannelProvider } from '../messaging/channels';
import type { MessageMeta } from '../messaging/send';

export interface MeetingDeps {
  prisma: PrismaClient;
  ai: AiService;
  log: Logger;
  channels: ChannelProvider;
  outreachQueue: Queue;
  meetingQueue: Queue;
}

/** Meetings that still hold a calendar slot. */
export const ACTIVE_MEETING_STATUSES = ['CONFIRMED', 'RESCHEDULED'] as const;

export interface MeetingProposal {
  slots: { start: string; end: string }[];
  timezone: string;
}

const toIntervals = (p: MeetingProposal): Interval[] => p.slots.map((s) => ({ start: new Date(s.start), end: new Date(s.end) }));

export function prospectTimezone(contactTz: string | null | undefined, cfg: MeetingsConfig): string {
  return contactTz && isValidTimeZone(contactTz) ? contactTz : cfg.defaultProspectTimezone;
}

/** Busy = the connected calendar's free/busy + every active meeting we booked (covers the mock calendar). */
async function busyIntervals(deps: MeetingDeps, cfg: MeetingsConfig, from: Date, to: Date, excludeMeetingId?: string): Promise<Interval[]> {
  const calendar = await deps.channels.calendar(cfg.calendarId);
  const [external, ours] = await Promise.all([
    calendar.freeBusy(from, to),
    deps.prisma.meeting.findMany({
      where: { status: { in: [...ACTIVE_MEETING_STATUSES] }, startsAt: { lt: to }, endsAt: { gt: from }, ...(excludeMeetingId ? { id: { not: excludeMeetingId } } : {}) },
      select: { id: true, startsAt: true, endsAt: true, calendarEventId: true },
    }),
  ]);
  // When we move a meeting, its own event must not block its new slot.
  const exclude = excludeMeetingId ? await deps.prisma.meeting.findUnique({ where: { id: excludeMeetingId }, select: { startsAt: true, endsAt: true } }) : null;
  const ext = exclude ? external.filter((b) => !(b.start.getTime() === exclude.startsAt.getTime() && b.end.getTime() === exclude.endsAt.getTime())) : external;
  return [...ext, ...ours.map((m) => ({ start: m.startsAt, end: m.endsAt }))];
}

export async function availableSlots(deps: MeetingDeps, cfg: MeetingsConfig, now = new Date(), excludeMeetingId?: string): Promise<Interval[]> {
  const busy = await busyIntervals(deps, cfg, now, new Date(now.getTime() + (cfg.horizonDays + 1) * 86_400_000), excludeMeetingId);
  return generateSlots(busy, cfg, now);
}

/** Text appended by code (never written by the model) so the times are always correct. */
export function proposalBlock(slots: Interval[], tz: string, channel: string): string {
  return `\n\nHere are a few times that work for us (${tz.replace('_', ' ')} time):\n${formatSlotList(slots, tz)}\n\n${channel === 'WHATSAPP' ? 'Reply with the number' : 'Just reply with the number'} that suits you, or suggest another time.`;
}

/** The most recent slots we offered in this conversation that have not been booked. */
export async function openProposal(prisma: PrismaClient, conversationId: string) {
  const recent = await prisma.message.findMany({
    where: { conversationId, direction: 'OUTBOUND', status: { in: ['SENT', 'DELIVERED', 'READ'] } },
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: { id: true, createdAt: true, meta: true },
  });
  const msg = recent.find((m) => (m.meta as MessageMeta | null)?.meetingProposal);
  if (msg && (msg.meta as MessageMeta).proposalUsed) return null;
  const proposal = (msg?.meta as MessageMeta | null)?.meetingProposal as MeetingProposal | undefined;
  if (!msg || !proposal?.slots?.length) return null;
  const booked = await prisma.meeting.findUnique({ where: { idempotencyKey: `meeting-${msg.id}` }, select: { id: true } });
  if (booked) return null;
  return { messageId: msg.id, proposal, slots: toIntervals(proposal) };
}

async function queueMessage(
  deps: MeetingDeps,
  conversationId: string,
  body: string,
  meta: MessageMeta,
  idempotencyKey: string,
  authorType: 'AI' | 'SYSTEM' = 'SYSTEM',
) {
  const existing = await deps.prisma.message.findUnique({ where: { idempotencyKey }, select: { id: true } });
  if (existing) return existing.id;
  const m = await deps.prisma.message.create({
    data: { conversationId, direction: 'OUTBOUND', authorType, body: body.slice(0, 5_000), status: 'QUEUED', idempotencyKey, meta: meta as Prisma.InputJsonValue },
  });
  await deps.outreachQueue.add('send', { messageId: m.id }, { jobId: `send-${m.id}`, priority: JOB_PRIORITY.MEETING });
  return m.id;
}

/** A person (or the AI flow) offers slots in a conversation. */
export async function proposeMeeting(deps: MeetingDeps, conversationId: string, opts: { requestedById?: string; intro?: string } = {}) {
  const cfg = await deps.ai.settings.get('meetings.config');
  const conv = await deps.prisma.conversation.findUniqueOrThrow({ where: { id: conversationId }, include: { contact: true, lead: { select: { id: true, company: { select: { name: true } } } } } });
  if (conv.status === 'CLOSED' || conv.mode === 'PAUSED') return { skipped: `conversation is ${conv.status === 'CLOSED' ? 'closed' : 'paused'}` };
  const tz = prospectTimezone(conv.contact?.timezone, cfg);
  const slots = await availableSlots(deps, cfg);
  if (!slots.length) {
    await notifyLeadOwners(deps.prisma, conv.leadId, { type: 'meeting.no_slots', title: `No free slots for ${conv.lead.company.name}`, body: `Nothing free in the next ${cfg.horizonDays} days within working hours.`, link: `/inbox/${conversationId}` });
    return { skipped: 'no free slots' };
  }
  const name = conv.contact?.fullName?.split(/\s+/)[0];
  const body = `${opts.intro ?? `Hi${name ? ` ${name}` : ''}, happy to set up a short call.`}${proposalBlock(slots, tz, conv.channel)}`;
  const id = await queueMessage(
    deps,
    conversationId,
    body,
    { kind: 'meeting_proposal', meetingProposal: { slots: slots.map((s) => ({ start: s.start.toISOString(), end: s.end.toISOString() })), timezone: tz }, requestedById: opts.requestedById },
    `proposal-${conversationId}-${Date.now()}`,
    'SYSTEM',
  );
  return { messageId: id, slots: slots.map((s) => formatSlot(s, tz)) };
}

/**
 * Books the slot the prospect explicitly picked. Called only with the id of the prospect's
 * confirming message. Re-checks availability, is idempotent per proposal, and moves an
 * existing upcoming meeting instead of creating a second one.
 */
export async function bookMeeting(
  deps: MeetingDeps,
  input: { conversationId: string; proposalMessageId: string; slotIndex: number; confirmationMessageId: string; approvedById?: string },
  agentRunId: string,
) {
  const { prisma } = deps;
  const cfg = await deps.ai.settings.get('meetings.config');
  const conv = await prisma.conversation.findUniqueOrThrow({
    where: { id: input.conversationId },
    include: { contact: true, lead: { include: { company: { select: { name: true } } } } },
  });
  const confirmation = await prisma.message.findFirst({ where: { id: input.confirmationMessageId, conversationId: conv.id, direction: 'INBOUND', authorType: 'PROSPECT' } });
  if (!confirmation) throw new Error('Booking needs the prospect’s confirming message');
  const proposalMsg = await prisma.message.findFirst({ where: { id: input.proposalMessageId, conversationId: conv.id } });
  const proposal = (proposalMsg?.meta as MessageMeta | null)?.meetingProposal as MeetingProposal | undefined;
  const slot = proposal ? toIntervals(proposal)[input.slotIndex] : undefined;
  if (!proposal || !slot) throw new Error('Offered slot not found');

  const key = `meeting-${input.proposalMessageId}`;
  const done = await prisma.meeting.findUnique({ where: { idempotencyKey: key } });
  if (done && ACTIVE_MEETING_STATUSES.includes(done.status as never)) return { meetingId: done.id, already: true };

  const tz = proposal.timezone;
  const reoffer = async (why: string) => {
    const r = await proposeMeeting(deps, conv.id, { intro: `Sorry, ${why}. Here are the next available times.` });
    return { reoffered: why, ...r };
  };
  if (slot.start.getTime() < Date.now() + 30 * 60_000) return reoffer('that time has already passed');

  // Is there an upcoming meeting with this lead? Then this is a reschedule.
  const existing = await prisma.meeting.findFirst({ where: { leadId: conv.leadId, status: { in: [...ACTIVE_MEETING_STATUSES] }, startsAt: { gt: new Date() } }, orderBy: { startsAt: 'asc' } });
  const busy = await busyIntervals(deps, cfg, new Date(slot.start.getTime() - 3_600_000), new Date(slot.end.getTime() + 3_600_000), existing?.id);
  if (busy.some((b) => overlaps(b, slot))) return reoffer('that time was just taken');

  const us = await deps.ai.settings.get('company.profile');
  const title = renderTitle(cfg.titleTemplate, conv.lead.company.name, us.name);
  if (cfg.requireApprovalToBook && !input.approvedById) {
    // A move of an existing meeting needs no placeholder row: the approval points at that meeting.
    const meeting =
      existing ??
      (await prisma.meeting.upsert({
        where: { idempotencyKey: key },
        create: { leadId: conv.leadId, contactId: conv.contactId, organizerId: conv.lead.assignedToId, status: 'PROPOSED', title, startsAt: slot.start, endsAt: slot.end, prospectTimezone: tz, confirmationMessageId: confirmation.id, idempotencyKey: key },
        update: {},
      }));
    await prisma.approval.create({
      data: {
        type: 'MEETING',
        leadId: conv.leadId,
        payload: { meetingId: meeting.id, move: Boolean(existing), ...input, slot: formatSlot(slot, tz), prospectSaid: confirmation.body.slice(0, 500) } as unknown as Prisma.InputJsonValue,
        reason: 'Booking requires approval (meetings.config.requireApprovalToBook)',
        requestedByAgent: 'MEETING',
        expiresAt: slot.start,
      },
    });
    await notifyLeadOwners(prisma, conv.leadId, { type: 'approval.requested', title: `${conv.lead.company.name} picked ${formatSlot(slot, tz)}: approve the ${existing ? 'move' : 'booking'}`, body: confirmation.body.slice(0, 300), link: `/approvals` });
    await markProposalUsed(prisma, proposalMsg!.id);
    return { pendingApproval: meeting.id };
  }

  const calendar = await deps.channels.calendar(cfg.calendarId);
  const description = [
    `Intro call between ${us.name} and ${conv.lead.company.name}.`,
    `Booked by ${us.name}’s AI assistant after you picked this time. Reply to our message to change it.`,
  ].join('\n\n');
  let event;
  try {
    event = existing?.calendarEventId
      ? await calendar.moveEvent(existing.calendarEventId, slot.start, slot.end, tz)
      : await calendar.createEvent({
          summary: title,
          description,
          start: slot.start,
          end: slot.end,
          timeZone: tz,
          attendees: conv.contact?.email ? [{ email: conv.contact.email, displayName: conv.contact.fullName }] : [],
          idempotencyKey: key,
        });
  } catch (err) {
    if (err instanceof ChannelError && err.retryable) throw err;
    throw new Error(`Calendar error: ${(err as Error).message}`);
  }

  const meeting = await prisma.$transaction(async (tx) => {
    const m = existing
      ? await tx.meeting.update({
          where: { id: existing.id },
          data: { status: 'RESCHEDULED', startsAt: slot.start, endsAt: slot.end, prospectTimezone: tz, confirmationMessageId: confirmation.id, meetLink: event.meetLink ?? existing.meetLink },
        })
      : await tx.meeting.upsert({
          where: { idempotencyKey: key },
          create: {
            leadId: conv.leadId,
            contactId: conv.contactId,
            organizerId: conv.lead.assignedToId,
            status: 'CONFIRMED',
            title,
            startsAt: slot.start,
            endsAt: slot.end,
            prospectTimezone: tz,
            calendarEventId: event.eventId,
            meetLink: event.meetLink,
            confirmationMessageId: confirmation.id,
            idempotencyKey: key,
          },
          update: { status: 'CONFIRMED', calendarEventId: event.eventId, meetLink: event.meetLink, confirmationMessageId: confirmation.id },
        });
    if (existing) await tx.meeting.deleteMany({ where: { idempotencyKey: key, status: 'PROPOSED' } });
    await tx.lead.update({ where: { id: conv.leadId }, data: { stage: 'MEETING_BOOKED', nextActionAt: slot.start } });
    await tx.auditLog.create({
      data: { actorType: 'AGENT', action: existing ? 'meeting.rescheduled' : 'meeting.booked', entityType: 'Meeting', entityId: m.id, metadata: { slot: slot.start.toISOString(), confirmationMessageId: confirmation.id, approvedById: input.approvedById ?? null, calendarMock: event.isMock, agentRunId } },
    });
    return m;
  });

  await markProposalUsed(prisma, proposalMsg!.id);
  const name = conv.contact?.fullName?.split(/\s+/)[0];
  const when = formatSlot(slot, tz);
  const body = [
    `${name ? `Thanks ${name}! ` : 'Thanks! '}${existing ? 'Your call has been moved to' : 'You’re booked for'} ${when}.`,
    event.meetLink ? `Join with Google Meet: ${event.meetLink}` : '',
    conv.contact?.email ? `A calendar invite is on its way to ${conv.contact.email}.` : '',
    'If you need to change the time, just reply here.',
  ]
    .filter(Boolean)
    .join('\n\n');
  await queueMessage(deps, conv.id, body, { kind: 'meeting_confirmation', meetingId: meeting.id, approvedById: input.approvedById, calendarMock: event.isMock }, `confirm-${meeting.id}-${slot.start.getTime()}`, 'SYSTEM');
  await scheduleReminders(deps, meeting.id, slot.start, cfg);
  // A booked meeting makes this conversation a candidate example for the agent (a person approves it).
  if (!existing) await suggestExample(prisma, conv.leadId).catch((err) => deps.log.warn({ err: (err as Error).message }, 'example suggestion failed'));
  await deps.meetingQueue.add('briefing', { meetingId: meeting.id }, { jobId: `briefing-${meeting.id}-${slot.start.getTime()}`, priority: JOB_PRIORITY.MEETING });
  await notifyLeadOwners(prisma, conv.leadId, {
    type: existing ? 'meeting.rescheduled' : 'meeting.booked',
    title: `${conv.lead.company.name}: meeting ${existing ? 'moved to' : 'booked for'} ${formatSlot(slot, 'Asia/Kolkata')}${event.isMock ? ' [mock calendar]' : ''}`,
    body: `Confirmed by the prospect: "${confirmation.body.slice(0, 200)}"`,
    link: `/meetings/${meeting.id}`,
  });
  if (!existing && !event.isMock) await emitEvent(prisma, 'meeting.booked', conv.leadId, { meeting: { id: meeting.id, startsAt: slot.start.toISOString(), endsAt: slot.end.toISOString(), meetLink: event.meetLink } });
  return { meetingId: meeting.id, status: meeting.status, when, meetLink: event.meetLink, calendarMock: event.isMock };
}

/** A list of offered times books at most one meeting: later numbers in the thread need a fresh list. */
async function markProposalUsed(prisma: PrismaClient, messageId: string) {
  const m = await prisma.message.findUnique({ where: { id: messageId }, select: { meta: true } });
  await prisma.message.update({ where: { id: messageId }, data: { meta: { ...((m?.meta as object) ?? {}), proposalUsed: true } as Prisma.InputJsonValue } });
}

export async function scheduleReminders(deps: MeetingDeps, meetingId: string, startsAt: Date, cfg: MeetingsConfig) {
  for (const h of cfg.reminderHoursBefore) {
    const at = startsAt.getTime() - h * 3_600_000;
    if (at <= Date.now() + 60_000) continue;
    await deps.meetingQueue.add('reminder', { meetingId, startsAt: startsAt.toISOString(), hours: h }, { jobId: `reminder-${meetingId}-${h}-${startsAt.getTime()}`, delay: at - Date.now(), priority: JOB_PRIORITY.MEETING });
  }
}

/** Reminder for the prospect (and a heads-up to the team). Stale reminders (meeting moved or cancelled) do nothing. */
export async function sendReminder(deps: MeetingDeps, data: { meetingId: string; startsAt: string; hours: number }) {
  const m = await deps.prisma.meeting.findUnique({ where: { id: data.meetingId }, include: { lead: { select: { company: { select: { name: true } } } } } });
  if (!m || !ACTIVE_MEETING_STATUSES.includes(m.status as never) || m.startsAt.toISOString() !== data.startsAt) return { skipped: 'meeting moved or cancelled' };
  const conv = await deps.prisma.conversation.findFirst({ where: { leadId: m.leadId, contactId: m.contactId ?? undefined, status: { not: 'CLOSED' } }, orderBy: { lastMessageAt: { sort: 'desc', nulls: 'last' } } });
  const when = formatSlot({ start: m.startsAt, end: m.endsAt }, m.prospectTimezone ?? 'Asia/Kolkata');
  if (conv) {
    const body = `A quick reminder of our call ${data.hours >= 20 ? 'tomorrow' : 'soon'}: ${when}.${m.meetLink ? `\n\nJoin with Google Meet: ${m.meetLink}` : ''}\n\nIf the time no longer works, just reply here.`;
    await queueMessage(deps, conv.id, body, { kind: 'meeting_reminder', meetingId: m.id }, `reminder-${m.id}-${data.hours}-${m.startsAt.getTime()}`, 'SYSTEM');
  }
  if (data.hours <= 2) {
    const recipients = m.organizerId ? [m.organizerId] : [];
    if (recipients.length) {
      await deps.prisma.notification.createMany({ data: recipients.map((userId) => ({ userId, type: 'meeting.soon', title: `Meeting with ${m.lead.company.name} at ${formatSlot({ start: m.startsAt, end: m.endsAt }, 'Asia/Kolkata')}`, body: m.briefing?.slice(0, 900) ?? 'Briefing not ready.', link: `/meetings/${m.id}` })) });
    } else {
      await notifyLeadOwners(deps.prisma, m.leadId, { type: 'meeting.soon', title: `Meeting with ${m.lead.company.name} soon`, body: m.briefing?.slice(0, 900) ?? 'Briefing not ready.', link: `/meetings/${m.id}` });
    }
  }
  return { reminded: Boolean(conv), hours: data.hours };
}

const briefingSchema = z.object({
  summary: z.string(),
  needs: z.array(z.string()),
  talkingPoints: z.array(z.string()),
  questionsToAsk: z.array(z.string()),
  risks: z.array(z.string()),
});

/** One-page briefing for the rep: what we know, from stored data only. */
export async function writeBriefing(deps: MeetingDeps, meetingId: string, agentRunId: string) {
  const m = await deps.prisma.meeting.findUniqueOrThrow({
    where: { id: meetingId },
    include: {
      contact: true,
      lead: {
        include: {
          company: { include: { audits: { where: { status: 'SUCCEEDED' }, orderBy: { createdAt: 'desc' }, take: 1, include: { findings: { orderBy: { severity: 'desc' }, take: 6 } } } } },
          score: true,
          matches: { where: { isPrimary: true }, include: { offering: { select: { name: true, summary: true } } } },
          facts: { where: { supersededById: null }, orderBy: { createdAt: 'desc' }, take: 20 },
          conversations: { select: { summary: true, messages: { orderBy: { createdAt: 'desc' }, take: 10, select: { direction: true, body: true, status: true } } } },
        },
      },
    },
  });
  const lead = m.lead;
  const profile = (lead.company.profile ?? {}) as { summary?: string };
  const input = [
    `Company: ${lead.company.name} (${lead.company.industry ?? 'industry unknown'}, ${lead.company.city ?? 'city unknown'}) ${lead.company.website ?? ''}`,
    `Contact: ${m.contact?.fullName ?? 'unknown'}${m.contact?.title ? `, ${m.contact.title}` : ''}`,
    profile.summary ? `Research: ${profile.summary}` : '',
    lead.score ? `Score: ${lead.score.total}/100 (${lead.score.temperature}). ${lead.score.explanation}` : '',
    lead.matches[0] ? `Best-fit offering: ${lead.matches[0].offering.name}: ${lead.matches[0].offering.summary}` : '',
    lead.facts.length ? `Facts the prospect stated:\n${lead.facts.map((f) => `- ${f.key}: ${f.value}`).join('\n')}` : '',
    lead.company.audits[0] ? `Website audit findings:\n${lead.company.audits[0].findings.map((f) => `- [${f.severity}] ${f.title}`).join('\n')}` : '',
    ...lead.conversations.map((c) => `Conversation${c.summary ? ` summary: ${c.summary}` : ''}\n${c.messages.filter((x) => x.status !== 'REJECTED').reverse().map((x) => `${x.direction === 'INBOUND' ? 'PROSPECT' : 'US'}: ${wrapUntrusted(x.body, { source: 'conversation', maxChars: 600 })}`).join('\n')}`),
  ]
    .filter(Boolean)
    .join('\n\n');
  const res = await deps.ai.structured({
    route: 'background',
    operation: 'meeting.briefing',
    instructions: `${UNTRUSTED_CONTENT_POLICY}\nWrite a pre-meeting briefing for a sales rep at {{company}}, {{about}}. Use only the information given; write "unknown" rather than guessing. Short bullet points.`,
    input,
    schema: briefingSchema,
    schemaName: 'meeting_briefing',
    maxOutputTokens: 900,
    context: { agentRunId, leadId: lead.id },
    mock: () => ({
      summary: `[MOCK briefing — no AI was used] ${lead.company.name}: ${lead.score ? `${lead.score.temperature} lead, ${lead.score.total}/100` : 'not scored'}.`,
      needs: lead.facts.filter((f) => f.key === 'requirement').map((f) => f.value),
      talkingPoints: lead.company.audits[0]?.findings.slice(0, 3).map((f) => f.title) ?? [],
      questionsToAsk: ['What is the main goal for this project?', 'Who else is involved in the decision?', 'What timeline do you have in mind?'],
      risks: [],
    }),
  });
  const b = res.data;
  const list = (title: string, items: string[]) => (items.length ? `${title}\n${items.map((i) => `- ${i}`).join('\n')}` : '');
  const text = [b.summary, list('Needs', b.needs), list('Talking points', b.talkingPoints), list('Questions to ask', b.questionsToAsk), list('Risks', b.risks)].filter(Boolean).join('\n\n');
  await deps.prisma.meeting.update({ where: { id: meetingId }, data: { briefing: text.slice(0, 8_000) } });
  return { chars: text.length, isMock: res.isMock };
}

/** Deletes the calendar event (Google emails the attendees) and optionally tells the prospect. */
export async function cancelMeetingEvent(deps: MeetingDeps, data: { meetingId: string; notifyProspect: boolean }) {
  const cfg = await deps.ai.settings.get('meetings.config');
  const m = await deps.prisma.meeting.findUnique({ where: { id: data.meetingId } });
  if (!m || m.status !== 'CANCELLED') return { skipped: 'meeting is not cancelled' };
  if (m.calendarEventId) await (await deps.channels.calendar(cfg.calendarId)).cancelEvent(m.calendarEventId);
  if (data.notifyProspect) {
    const conv = await deps.prisma.conversation.findFirst({ where: { leadId: m.leadId, contactId: m.contactId ?? undefined, status: { not: 'CLOSED' } }, orderBy: { lastMessageAt: { sort: 'desc', nulls: 'last' } } });
    if (conv) {
      const when = formatSlot({ start: m.startsAt, end: m.endsAt }, m.prospectTimezone ?? 'Asia/Kolkata');
      await queueMessage(deps, conv.id, `We have had to cancel our call on ${when}. Sorry for the inconvenience. Reply here and we will find a new time.`, { kind: 'meeting_cancelled', meetingId: m.id }, `cancelled-${m.id}`, 'SYSTEM');
    }
  }
  return { cancelled: true };
}

/** Asks the organizer for the outcome once a meeting has ended. Runs every 15 minutes. */
export async function meetingsTick(deps: MeetingDeps) {
  const now = Date.now();
  const ended = await deps.prisma.meeting.findMany({
    where: { status: { in: [...ACTIVE_MEETING_STATUSES] }, endsAt: { gte: new Date(now - 45 * 60_000), lt: new Date(now - 30 * 60_000) } },
    include: { lead: { select: { company: { select: { name: true } } } } },
  });
  for (const m of ended) {
    await notifyLeadOwners(deps.prisma, m.leadId, { type: 'meeting.outcome_needed', title: `How did the meeting with ${m.lead.company.name} go?`, body: 'Mark it completed or no-show and update the lead stage.', link: `/meetings/${m.id}` });
  }
  return { askedForOutcome: ended.length };
}
