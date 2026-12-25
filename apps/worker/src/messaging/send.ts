import type { AiService } from '@appzeto/ai';
import { acquireConversationLock, findSuppression, onWhatsAppFailure, type Prisma, type PrismaClient, releaseConversationLock } from '@appzeto/database';
import { ChannelError, type WhatsAppChannel } from '@appzeto/integrations';
import { countrySpellings, HOME_COUNTRY, inSendWindow, demoAttachment, inWhatsAppServiceWindow, isFreeMailbox, isInternational, marketFor, marketSwitchFor, nextSendWindowStart, PRE_CONTACT_STAGES, sendWindowFor, type TemplateSend, templateBlanks, whatsappEmailUrl, type WorkerEnv } from '@appzeto/shared';
import { sendTimeWindow } from '../learning/ab-tests';
import type { Logger } from 'pino';
import { DeferError } from '../runtime/agent-job';
import type { ChannelProvider } from './channels';
import { composeEmail, composeWhatsApp, unsubscribeUrl } from './compose';
import { websiteCheckOpening } from './website-check';
import { backInLine, fillTemplate, planWhatsAppFollowUp } from './whatsapp';

export interface SendDeps {
  prisma: PrismaClient;
  ai: AiService;
  log: Logger;
  channels: ChannelProvider;
  env: WorkerEnv;
}

/** Kinds of outbound message, stored in Message.meta.kind. */
export type OutboundKind = 'first_outreach' | 'campaign' | 'follow_up' | 'reply' | 'human' | 'meeting_proposal' | 'meeting_confirmation' | 'meeting_reminder' | 'meeting_cancelled';

export interface MessageMeta {
  /** The AI's last reply before a person takes the chat: it may still go out. */
  lastBeforePerson?: boolean;
  kind?: OutboundKind;
  aiMock?: boolean;
  approvedById?: string;
  rfcMessageId?: string | null;
  references?: string[];
  channelMock?: boolean;
  guardrails?: unknown;
  followUpId?: string;
  /** WhatsApp: this message is an approved template with these values */
  template?: TemplateSend;
  /** The WhatsApp campaign that opened the chat */
  waCampaignId?: string;
  /** Demos whose file should also be sent into a WhatsApp chat, after the text with the tracked link */
  attachDemoIds?: string[];
  [k: string]: unknown;
}

const startOfUtcDay = () => new Date(new Date().setUTCHours(0, 0, 0, 0));

/**
 * The only code that delivers a message. Every gate is re-checked here at send time
 * (state may have changed since the draft): message state, suppression, consent,
 * takeover, AI pause, mock-AI safety, WhatsApp rules, send window, daily caps, lock.
 * Returns what happened; throws DeferError to wait, or a retryable error to retry.
 */
export async function sendMessage(deps: SendDeps, messageId: string) {
  const { prisma } = deps;
  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    include: { conversation: { include: { contact: true, lead: { include: { company: { select: { id: true, domain: true, name: true, country: true } }, campaign: true } } } } },
  });
  if (!msg) return { skipped: 'message deleted' };
  if (msg.status !== 'QUEUED') return { skipped: `message is ${msg.status}` };
  const conv = msg.conversation;
  const contact = conv.contact;
  const lead = conv.lead;
  const meta = (msg.meta ?? {}) as MessageMeta;
  const isAi = msg.authorType === 'AI';
  const policy = await deps.ai.settings.get('outreach.policy');

  const reject = async (reason: string) => {
    await prisma.message.update({ where: { id: msg.id }, data: { status: 'REJECTED', error: reason.slice(0, 500) } });
    if (meta.followUpId) await prisma.followUp.update({ where: { id: meta.followUpId }, data: { status: 'SKIPPED', skipReason: reason.slice(0, 300) } }).catch(() => undefined);
    deps.log.info({ messageId, reason }, 'message not sent');
    return { rejected: reason };
  };

  // ── Compliance gates ──
  if (!contact) return reject('No contact on this conversation');
  // A website chat answers the person who is typing right now; blocks are about contacting an address or number.
  const isWebChat = conv.channel === 'WEBCHAT';
  const suppressed = isWebChat ? null : await findSuppression(prisma, { email: contact.email, phoneE164: contact.phoneE164, domain: lead.company.domain });
  if (suppressed) return reject(`Suppressed (${suppressed.reason})`);
  if (contact.consentStatus === 'WITHDRAWN') return reject('Contact withdrew consent');
  // A draft a person approved may go out even after the thread was handed to a human.
  const humanApproved = Boolean(meta.approvedById);
  if (isAi && !humanApproved && conv.mode !== 'AI' && !(conv.mode === 'HUMAN' && meta.lastBeforePerson)) return reject(`A person handles this conversation (mode ${conv.mode})`);
  if (isAi && !humanApproved && lead.aiPaused) return reject('AI is paused for this lead');
  if (conv.mode === 'PAUSED') return reject('Conversation is paused');
  if ((lead.stage === 'DISQUALIFIED' && !isWebChat) || lead.stage === 'LOST') return reject(`Lead is ${lead.stage}`);

  const isWhatsApp = conv.channel === 'WHATSAPP';
  const emailChannel = isWhatsApp || isWebChat ? null : await deps.channels.email();
  const waChannel = isWhatsApp ? await deps.channels.whatsapp() : null;
  const channelIsMock = (emailChannel ?? waChannel)?.isMock ?? false;
  // Text from the mock AI must never reach a real person unless someone approved it.
  if (isAi && meta.aiMock && !channelIsMock && !meta.approvedById) return reject('Mock AI text cannot be sent on a real channel without human approval');

  if (isWebChat) {
    // Nothing to check: the message appears in the visitor's chat window.
  } else if (!isWhatsApp) {
    if (!contact.email) return reject('Contact has no email address');
    if (contact.emailStatus === 'BOUNCED' || contact.emailStatus === 'INVALID') return reject(`Email address is ${contact.emailStatus}`);
  } else {
    if (!contact.phoneE164) return reject('Contact has no WhatsApp number');
    // Free-form messages only inside the 24h window the contact opened; never cold WhatsApp.
    const windowOpen = inWhatsAppServiceWindow(conv.lastInboundAt);
    if (meta.template && contact.consentStatus !== 'GRANTED') return reject('No recorded opt-in for template messages');
    if (meta.kind === 'campaign') {
      if (conv.lastInboundAt && conv.lastInboundAt > msg.createdAt) return reject('They wrote to us first');
      const c = await prisma.whatsAppCampaign.findUnique({ where: { id: meta.waCampaignId ?? '' }, select: { status: true } });
      if (c?.status !== 'ACTIVE') {
        await backInLine(prisma, msg.id);
        return { held: 'campaign is not running' };
      }
    }
    if (meta.source === 'call_list' && !policy.whatsappTemplate && !meta.template) return reject('No approved opening template is set');
    if (!windowOpen && !meta.template) {
      if (meta.kind === 'follow_up') return reject('The 24-hour window closed before this follow-up');
      if (contact.consentStatus !== 'GRANTED') return reject('Outside the WhatsApp 24-hour window and no recorded opt-in');
      if (!policy.whatsappTemplate) return reject('Outside the WhatsApp 24-hour window: an approved template is required (outreach.policy.whatsappTemplate)');
    }
  }

  // The automatic-sending switch was turned off while this first email waited for its turn: a person decides now.
  if (isAi && meta.kind === 'first_outreach' && !humanApproved && !policy.autoSendFirstEmails[isInternational(lead.company.country) ? 'international' : 'india']) {
    await prisma.$transaction(async (tx) => {
      const held = await tx.message.updateMany({ where: { id: msg.id, status: 'QUEUED', error: null }, data: { status: 'PENDING_APPROVAL' } });
      if (!held.count) return;
      await tx.approval.create({
        data: { type: 'FIRST_OUTREACH', leadId: lead.id, messageId: msg.id, payload: { subject: conv.subject, body: msg.body, to: contact.email, contactName: contact.fullName }, reason: 'Automatic sending was turned off before this email went out', requestedByAgent: 'CONVERSATION' },
      });
    });
    return { held: 'automatic sending is off' };
  }

  // ── Pacing (unsolicited messages only; replies to the prospect go out immediately) ──
  const unsolicited = meta.kind === 'first_outreach' || meta.kind === 'follow_up' || meta.kind === 'campaign';
  if (unsolicited) {
    // Abroad, cold email goes out in the prospect's own business hours and work week.
    const market = marketFor(lead.company.country);
    const allowed = sendWindowFor(policy.sendWindow, lead.company.country, contact.timezone);
    if (!isWhatsApp && market?.businessEmailOnly && isFreeMailbox(contact.email)) return reject(`${market.name}: cold email only to business addresses, not a personal mailbox`);
    // Settings → Markets: a switched-off country waits (checked again every 6 hours) instead of being dropped.
    const sw = marketSwitchFor(await deps.ai.settings.get('markets.config'), lead.company.country);
    if (!sw.enabled) throw new DeferError(new Date(Date.now() + 6 * 3_600_000), `${sw.name} is switched off in Settings → Markets`);
    // A/B test: a first email waits for its two-hour slot, always inside the allowed window.
    const { window: sendWin, slot } = meta.kind === 'first_outreach' ? await sendTimeWindow(prisma, await deps.ai.settings.get('tests.config'), lead, sw.code, allowed) : { window: allowed, slot: null };
    if (!inSendWindow(sendWin)) {
      const why = slot && inSendWindow(allowed) ? `Waiting for its send-time test slot (${slot.replace('-', ':00 to ')}:00)` : market && market.code !== 'IN' ? `Outside ${market.name} business hours` : 'Outside the send window';
      throw new DeferError(nextSendWindowStart(sendWin), why);
    }
    if (meta.kind === 'first_outreach') {
      const spellings = countrySpellings(sw.code);
      const company = sw.code === HOME_COUNTRY ? { OR: [{ country: null }, { country: { in: spellings } }] } : { country: { in: spellings } };
      const marketToday = await prisma.message.count({
        where: { sentAt: { gte: startOfUtcDay() }, meta: { path: ['kind'], equals: 'first_outreach' }, conversation: { lead: { company } } },
      });
      if (marketToday >= sw.dailyFirstEmails) {
        const tomorrow = new Date(startOfUtcDay().getTime() + 86_400_000);
        throw new DeferError(nextSendWindowStart(sendWin, tomorrow), `Daily first-email limit for ${sw.name} (${sw.dailyFirstEmails}) reached`);
      }
    }
    const sentToday = await prisma.message.count({ where: { direction: 'OUTBOUND', status: { in: ['SENT', 'DELIVERED', 'READ'] }, sentAt: { gte: startOfUtcDay() }, conversation: { channel: 'EMAIL' }, authorType: 'AI' } });
    if (!isWhatsApp && sentToday >= policy.maxEmailsPerDay) {
      const tomorrow = new Date(startOfUtcDay().getTime() + 86_400_000);
      throw new DeferError(nextSendWindowStart(sendWin, tomorrow), `Daily email limit (${policy.maxEmailsPerDay}) reached`);
    }
    if (meta.kind === 'first_outreach' && lead.campaign) {
      const campaignToday = await prisma.message.count({
        where: { sentAt: { gte: startOfUtcDay() }, meta: { path: ['kind'], equals: 'first_outreach' }, conversation: { lead: { campaignId: lead.campaign.id } } },
      });
      if (campaignToday >= lead.campaign.dailyOutreachLimit) {
        const tomorrow = new Date(startOfUtcDay().getTime() + 86_400_000);
        throw new DeferError(nextSendWindowStart(sendWin, tomorrow), `Campaign daily outreach limit (${lead.campaign.dailyOutreachLimit}) reached`);
      }
    }
  }

  // ── Lock + claim: never two senders, never a double send ──
  const lock = await acquireConversationLock(prisma, conv.id);
  if (!lock) throw new DeferError(new Date(Date.now() + 30_000), 'Conversation is locked by another sender');
  try {
    const claim = await prisma.message.updateMany({ where: { id: msg.id, status: 'QUEUED', OR: [{ error: null }, { error: { not: 'SENDING' } }] }, data: { error: 'SENDING' } });
    if (claim.count === 0) {
      // A previous attempt stopped mid-send: the provider may have accepted it. Do not risk a duplicate.
      await prisma.message.update({ where: { id: msg.id }, data: { status: 'FAILED', error: 'Send outcome unknown (worker stopped while sending). Check the mailbox before resending.' } });
      return { failed: 'outcome unknown' };
    }

    let externalId: string;
    let threadId = conv.externalThreadId;
    let rfcMessageId: string | null = null;
    /** What the person really received, when that differs from the draft */
    let sentBody: string | null = null;
    try {
      if (emailChannel) {
        const lastInbound = await prisma.message.findFirst({ where: { conversationId: conv.id, direction: 'INBOUND' }, orderBy: { createdAt: 'desc' }, select: { meta: true } });
        const lastAny = await prisma.message.findFirst({ where: { conversationId: conv.id, status: { in: ['SENT', 'DELIVERED', 'READ', 'RECEIVED'] } }, orderBy: { createdAt: 'desc' }, select: { meta: true } });
        const parent = ((lastInbound ?? lastAny)?.meta ?? {}) as MessageMeta;
        const unsub = unsubscribeUrl(deps.env.API_PUBLIC_URL, deps.env.ENCRYPTION_KEY, `email:${contact.emailNormalized ?? contact.email}`, contact.id);
        const { text, html } = composeEmail(msg.body, {
          senderName: policy.senderName,
          aiDisclosure: policy.aiDisclosure,
          companyLegalName: policy.companyLegalName,
          companyAddress: policy.companyAddress,
          unsubscribeUrl: unsub,
          whatsappUrl: whatsappEmailUrl(await deps.ai.settings.get('capture.config'), (await deps.ai.settings.get('company.profile')).name, conv.id),
          aiWritten: isAi,
        });
        const subject = conv.subject ?? `Hello from ${policy.senderName}`;
        const result = await emailChannel.send({
          to: contact.email!,
          toName: contact.fullName,
          fromName: policy.senderName,
          subject: threadId && !/^re:/i.test(subject) && meta.kind !== 'first_outreach' ? `Re: ${subject}` : subject,
          text,
          html,
          threadId,
          inReplyTo: parent.rfcMessageId ?? null,
          references: [...(parent.references ?? []), ...(parent.rfcMessageId ? [parent.rfcMessageId] : [])].slice(-10),
          listUnsubscribeUrl: unsub,
          listUnsubscribeMailto: emailChannel.isMock ? null : emailChannel.address,
          idempotencyKey: msg.idempotencyKey ?? msg.id,
        });
        externalId = result.externalId;
        threadId = result.threadId;
        rfcMessageId = result.rfcMessageId;
      } else if (isWebChat) {
        externalId = `webchat-${msg.id}`; // the window fetches it from the API
      } else {
        // Templates do not introduce the AI. Counted by subtraction: a NOT on a missing JSON key matches nothing.
        const aiSent = { conversationId: conv.id, authorType: 'AI', status: { in: ['SENT', 'DELIVERED', 'READ'] } } satisfies Prisma.MessageWhereInput;
        const firstAi = (await prisma.message.count({ where: aiSent })) === (await prisma.message.count({ where: { ...aiSent, meta: { path: ['template', 'name'], string_starts_with: '' } } }));
        if (!meta.template && (meta.source === 'call_list' || !inWhatsAppServiceWindow(conv.lastInboundAt))) {
          // Free text is not allowed now, or the call list asked for the template (its body is only a note): the approved opening template goes out instead, and the chat shows exactly that.
          // Someone who agreed on a call reads what we found on their own website, once WhatsApp has approved that message.
          const provider = await deps.channels.whatsappProvider();
          const check = meta.source === 'call_list' ? await websiteCheckOpening(prisma, lead.company, provider) : null;
          const t = check ? { name: check.template.name, language: check.template.language, variables: check.variables } : policy.whatsappTemplate!;
          const row = check?.template ?? (await prisma.whatsAppTemplate.findFirst({ where: { provider, name: t.name, language: t.language } }));
          const filled = await fillTemplate(deps, { name: t.name, language: t.language, namedBlanks: row?.namedBlanks ?? false, body: row?.body ?? '', blanks: row ? templateBlanks(row.body) : ['1'] }, t.variables, lead.id, contact.fullName);
          if (meta.source !== 'call_list') meta.unsentText = msg.body;
          meta.template = filled.send;
          sentBody = filled.body || `WhatsApp opening template "${t.name}"`;
        }
        const r = meta.template
          ? await waChannel!.sendTemplate(contact.phoneE164!, meta.template.name, meta.template.language, meta.template.params, { names: meta.template.names, messageId: msg.id })
          : await waChannel!.sendText(contact.phoneE164!, composeWhatsApp(msg.body, isAi, firstAi, (await deps.ai.settings.get('company.profile')).name));
        externalId = r.externalId;
        threadId = contact.phoneE164;
      }
    } catch (err) {
      const retryable = err instanceof ChannelError ? err.retryable : true;
      await prisma.message.update({ where: { id: msg.id }, data: retryable ? { error: null } : { status: 'FAILED', error: (err as Error).message.slice(0, 500) } });
      if (retryable) throw err;
      if (isWhatsApp) {
        await onWhatsAppFailure(prisma, { phoneE164: contact.phoneE164, code: (err as ChannelError).code, templateName: meta.template?.name });
        if (meta.followUpId) await prisma.followUp.update({ where: { id: meta.followUpId }, data: { status: 'FAILED', skipReason: (err as Error).message.slice(0, 300) } });
      }
      return { failed: (err as Error).message };
    }

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.message.update({
        where: { id: msg.id },
        data: { status: 'SENT', externalId, sentAt: now, error: null, ...(sentBody ? { body: sentBody } : {}), meta: { ...meta, rfcMessageId, channelMock: channelIsMock } as unknown as Prisma.InputJsonValue },
      });
      await tx.conversation.update({ where: { id: conv.id }, data: { externalThreadId: threadId, lastMessageAt: now, status: 'WAITING_PROSPECT' } });
      await tx.lead.update({
        where: { id: lead.id },
        data: { lastContactedAt: now, ...((PRE_CONTACT_STAGES as readonly string[]).includes(lead.stage) ? { stage: 'CONTACTED' } : {}) },
      });
      if (meta.followUpId) await tx.followUp.update({ where: { id: meta.followUpId }, data: { status: 'SENT', messageId: msg.id } });
      // After an unsolicited email, schedule the next follow-up (stops automatically on reply).
      if (unsolicited && !isWhatsApp) {
        const sentFollowUps = await tx.followUp.count({ where: { conversationId: conv.id, status: 'SENT' } });
        if (sentFollowUps < policy.maxFollowUps) {
          const exists = await tx.followUp.findFirst({ where: { conversationId: conv.id, status: { in: ['SCHEDULED', 'PENDING_APPROVAL'] } } });
          if (!exists) {
            await tx.followUp.create({
              data: {
                leadId: lead.id,
                conversationId: conv.id,
                channel: 'EMAIL',
                sequenceStep: sentFollowUps + 1,
                scheduledFor: new Date(now.getTime() + policy.minDaysBetweenFollowUps * 86_400_000),
                reason: sentFollowUps + 1 === policy.maxFollowUps ? 'Final polite follow-up' : `Follow-up ${sentFollowUps + 1} (no reply yet)`,
              },
            });
          }
        }
      }
    });
    if (isWhatsApp && isAi) await planWhatsAppFollowUp(deps, conv, meta, lead.company.country, contact.timezone).catch((err) => deps.log.warn({ err: (err as Error).message }, 'WhatsApp follow-up not planned'));
    // The text already carries the link, so a file that cannot be sent never fails or repeats the message.
    const attachments = isWhatsApp && meta.attachDemoIds?.length && inWhatsAppServiceWindow(conv.lastInboundAt) ? await sendDemoFiles(deps, waChannel!, contact.phoneE164!, lead.id, meta.attachDemoIds) : [];
    if (attachments.length) await prisma.message.update({ where: { id: msg.id }, data: { meta: { ...meta, rfcMessageId, channelMock: channelIsMock, attachments } as unknown as Prisma.InputJsonValue } });
    return { sent: true, externalId, channel: conv.channel, mock: channelIsMock, ...(attachments.length ? { attachments } : {}) };
  } finally {
    await releaseConversationLock(prisma, conv.id, lock);
  }
}

/** Sends the video or PDF of each demo into the chat. Store pages and YouTube links have no file and are skipped. */
async function sendDemoFiles(deps: SendDeps, channel: WhatsAppChannel, to: string, leadId: string, assetIds: string[]) {
  const out: { title: string; sent: boolean; error?: string }[] = [];
  if (!channel.sendMedia) return out;
  const links = await deps.prisma.demoLink.findMany({ where: { leadId, assetId: { in: assetIds } }, include: { asset: true } });
  for (const l of links) {
    const media = demoAttachment(l.asset, deps.env.API_PUBLIC_URL, l.token);
    if (!media) continue;
    try {
      await channel.sendMedia(to, media);
      out.push({ title: l.asset.title, sent: true });
    } catch (err) {
      deps.log.warn({ leadId, assetId: l.assetId, err: (err as Error).message }, 'demo file not sent');
      out.push({ title: l.asset.title, sent: false, error: (err as Error).message.slice(0, 300) });
    }
  }
  return out;
}
