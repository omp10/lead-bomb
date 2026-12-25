import { type AiService, retrieve, UNTRUSTED_CONTENT_POLICY, wrapUntrusted } from '@appzeto/ai';
import { findSuppression, type Prisma, type PrismaClient } from '@appzeto/database';
import { chooseOpener } from '../learning/learning';
import { checkGuardrails, companyHosts, emailRank, type GuardrailViolation, isInternational, marketGuidance, marketSwitchFor, playbookBrief } from '@appzeto/shared';
import type { Queue } from 'bullmq';
import type { Logger } from 'pino';
import { z } from 'zod';
import { ChannelNotConnectedError, type ChannelProvider } from '../messaging/channels';
import type { MessageMeta } from '../messaging/send';

export const emailDraftSchema = z.object({
  subject: z.string(),
  body: z.string(),
  /** The specific facts about this business the email relies on (for the reviewer). */
  personalisation: z.array(z.string()),
});
type EmailDraft = z.infer<typeof emailDraftSchema>;

const BASE_RULES = `${UNTRUSTED_CONTENT_POLICY}
Writing rules:
- Plain text, no markdown, no links, no attachments, no emojis. Do not add a signature or footer: they are added automatically.
- Be specific and honest: mention one or two concrete observations about their business from the facts given. Never invent facts, numbers, clients or results.
- Load times were measured on a simulated basic phone with a slow connection: say so whenever you give one.
- Past work: say only that we built it. Never say a client runs on, uses or was built with one of our products unless the material says exactly that.
- Never mention prices, discounts, delivery timelines or guarantees.
- Do not pretend to know them or to have worked with them. Do not create urgency or pressure.
- One soft call to action (reply, or a short call if useful). Respectful, warm, concise.
- Greet by first name if a contact name is given, otherwise "Hi {Company} team".`;

const FIRST_INSTRUCTIONS = `You write a first, personalised business email from {{company}} to a business that may benefit from one specific offering. {{company}} (based in {{base}}) is {{about}}.
${BASE_RULES}
- 70–130 words. Subject under 60 characters, specific, not clickbait.`;

const FOLLOW_UP_INSTRUCTIONS = `You write a short follow-up email in an existing thread from {{company}}, {{about}}. The prospect has not replied.
${BASE_RULES}
- 40–90 words. Add one new, useful point (a different observation or a relevant capability) instead of repeating the first email.
- If this is the final follow-up, say you will not follow up again and leave the door open. Keep the subject as given.`;

export interface OutreachDeps {
  prisma: PrismaClient;
  ai: AiService;
  log: Logger;
  channels: ChannelProvider;
  outreachQueue: Queue;
}

const MAX_BODY = 1_400;

/** Facts the email may use: measured audit findings, discovery evidence, research summary, approved docs. */
async function gatherContext(deps: OutreachDeps, leadId: string, agentRunId: string) {
  const lead = await deps.prisma.lead.findUniqueOrThrow({
    where: { id: leadId },
    include: {
      company: { include: { audits: { where: { status: 'SUCCEEDED' }, orderBy: { createdAt: 'desc' }, take: 1, include: { findings: { where: { basis: 'CONFIRMED' }, orderBy: { severity: 'desc' }, take: 8 } } } } },
      matches: { where: { isPrimary: true }, include: { offering: { include: { caseStudies: { where: { isApproved: true }, take: 2 } } } } },
      campaign: { select: { agent: true } },
      evidence: { where: { kind: { in: ['BUYING_INTENT', 'JOB_LISTING', 'EXPANSION', 'NEWS', 'SOCIAL_POST'] } }, orderBy: { confidence: 'desc' }, take: 4 },
    },
  });
  const primary = lead.matches[0]?.offering ?? null;
  const chunks = primary
    ? await retrieve(deps.prisma, deps.ai, `${primary.name} ${primary.summary} benefits for ${lead.company.industry ?? 'business'}`, {
        k: 3,
        offeringIds: [primary.id],
        context: { agentRunId, leadId },
      }).catch(() => [])
    : [];
  const profile = (lead.company.profile ?? {}) as { summary?: string; isMock?: boolean };
  const facts = [
    `Company: ${lead.company.name}${lead.company.city ? `, ${lead.company.city}` : ''}${isInternational(lead.company.country) ? `, ${lead.company.country}` : ''}${lead.company.industry ? ` (${lead.company.industry})` : ''}`,
    profile.summary && !profile.isMock ? `Research summary: ${profile.summary}` : '',
    ...lead.evidence.map((e) => wrapUntrusted(`${e.title}: ${e.snippet}`, { source: e.sourceUrl ?? 'evidence', maxChars: 500 })),
    ...(lead.company.audits[0]?.findings ?? []).slice(0, 4).map((f) => `Measured on their website: ${f.title} (${f.evidence.slice(0, 200)})`),
  ].filter(Boolean);
  const approved = [
    primary ? `Offering: ${primary.name}: ${primary.summary}. Features: ${primary.features.slice(0, 6).join('; ')}` : '',
    ...chunks.map((c) => `Approved info: ${c.content.slice(0, 600)}`),
    ...(primary?.caseStudies ?? []).map((c) => `Approved case study: ${c.title}: ${c.summary}`),
    primary?.pricingGuidance ? `Approved pricing guidance: ${primary.pricingGuidance}` : '',
  ].filter(Boolean);
  // The vertical agent's playbook: angle, pains and tone steer the message; its objection answers are approved material.
  const agent = lead.campaign?.agent ?? null;
  const playbook = agent ? playbookBrief(agent, ['pitch', 'questions']) : '';
  if (agent) approved.push(playbookBrief(agent, ['pitch', 'objections']));
  return { lead, primary, facts, approved, market: marketGuidance(lead.company.country), playbook };
}

async function draftWithGuardrails(
  deps: OutreachDeps,
  op: string,
  instructions: string,
  input: string,
  approvedText: string,
  mock: () => EmailDraft,
  runCtx: { agentRunId: string; leadId: string; campaignId?: string },
): Promise<{ draft: EmailDraft; violations: GuardrailViolation[]; isMock: boolean }> {
  const allowedLinkHosts = companyHosts(await deps.ai.settings.get('company.profile'));
  const guard = (d: EmailDraft) => checkGuardrails(`${d.subject}\n${d.body}`, { approvedText, maxLength: MAX_BODY, allowedLinkHosts });
  let res = await deps.ai.structured({ route: 'standard', operation: op, instructions, input, schema: emailDraftSchema, schemaName: 'email_draft', maxOutputTokens: 700, context: runCtx, mock });
  let violations = guard(res.data);
  if (violations.length && !res.isMock) {
    // One corrective attempt, then a person decides.
    res = await deps.ai.structured({
      route: 'standard',
      operation: `${op}.retry`,
      instructions,
      input: `${input}\n\nYour previous draft broke these rules, rewrite it without them: ${violations.map((v) => v.detail).join('; ')}`,
      schema: emailDraftSchema,
      schemaName: 'email_draft',
      maxOutputTokens: 700,
      context: runCtx,
      mock,
    });
    violations = guard(res.data);
  }
  return { draft: res.data, violations, isMock: res.isMock };
}

/**
 * Drafts the first outreach email for a qualified lead. Creates the conversation, the
 * message and (when policy or safety requires) an approval; otherwise queues the send.
 * Idempotent per lead and contact.
 */
export async function draftFirstOutreach(deps: OutreachDeps, leadId: string, agentRunId: string, opts: { requestedById?: string } = {}) {
  const { prisma } = deps;
  const lead0 = await prisma.lead.findUniqueOrThrow({
    where: { id: leadId },
    include: { campaign: true, company: { include: { contacts: true } }, conversations: { where: { channel: 'EMAIL' }, select: { id: true } } },
  });
  if (lead0.conversations.length) return { skipped: 'an email conversation already exists' };
  if (lead0.aiPaused) return { skipped: 'AI paused for this lead' };
  if (!['QUALIFIED', 'NEW', 'RESEARCHING', 'UNQUALIFIED'].includes(lead0.stage)) return { skipped: `lead is ${lead0.stage}` };
  if (!opts.requestedById && lead0.stage !== 'QUALIFIED') return { skipped: 'lead is not qualified' };
  // No AI spend on drafts for a country that is switched off (a person can still ask for one).
  const sw = marketSwitchFor(await deps.ai.settings.get('markets.config'), lead0.company.country);
  if (!sw.enabled && !opts.requestedById) return { skipped: `${sw.name} is switched off in Settings → Markets` };

  // Pick the best reachable contact: decision makers first, never suppressed or bounced.
  const candidates = lead0.company.contacts
    .filter((c) => c.email && c.emailStatus !== 'BOUNCED' && c.emailStatus !== 'INVALID' && c.consentStatus !== 'WITHDRAWN')
    .sort((a, b) => Number(b.id === lead0.primaryContactId) - Number(a.id === lead0.primaryContactId) || Number(b.isDecisionMaker ?? false) - Number(a.isDecisionMaker ?? false) || emailRank(a.email!) - emailRank(b.email!) || Number(Boolean(b.fullName)) - Number(Boolean(a.fullName)));
  let contact = null;
  for (const c of candidates) {
    if (!(await findSuppression(prisma, { email: c.email, domain: lead0.company.domain }))) {
      contact = c;
      break;
    }
  }
  if (!contact) return { skipped: 'no reachable email contact (missing, bounced, suppressed or withdrawn)' };

  const { lead: full, primary, facts, approved, market, playbook } = await gatherContext(deps, leadId, agentRunId);
  // A/B test: two openers per agent and city; the weekly review keeps the one that gets replies and meetings.
  const opener = full.campaign?.agent ? await chooseOpener(prisma, full.campaign.agent, lead0.company.city) : null;
  const firstName = contact.fullName?.split(/\s+/)[0] ?? null;
  const us = await deps.ai.settings.get('company.profile');
  const input = [
    `Recipient: ${contact.fullName ?? 'unknown name'}${contact.title ? `, ${contact.title}` : ''} at ${lead0.company.name}`,
    `Offering to introduce: ${primary ? primary.name : `what ${us.name} does: ${us.about}`}`,
    market,
    playbook ? `${playbook}\nOpen with the playbook angle tied to a fact about this business, and end with ONE of the qualifying questions instead of a generic call request when it fits.` : '',
    opener ? `Opening angle for THIS email (use it instead of the playbook angle): ${opener.angle}` : '',
    'Facts about the business:',
    ...facts,
    'Approved material (the only claims you may make about us):',
    ...approved,
  ].filter(Boolean).join('\n\n');
  const approvedText = approved.join('\n');

  const { draft, violations, isMock } = await draftWithGuardrails(
    deps,
    'outreach.first',
    FIRST_INSTRUCTIONS,
    input,
    approvedText,
    () => ({
      subject: `[MOCK] An idea for ${lead0.company.name}`.slice(0, 60),
      body: `[MOCK — no AI was used; edit before sending]\n\nHi ${firstName ?? `${lead0.company.name} team`},\n\nWhile looking at ${lead0.company.name} we noticed: ${facts.find((f) => f.startsWith('Measured'))?.replace('Measured on their website: ', '') ?? 'a few things on your website that could be improved'}.\n\n${us.name} offers ${primary?.name ?? 'services'} for businesses like yours. Would a short call to share a few ideas be useful?`,
      personalisation: facts.slice(0, 2),
    }),
    { agentRunId, leadId, campaignId: lead0.campaignId ?? undefined },
  );

  const policy = await deps.ai.settings.get('outreach.policy');
  // No mailbox yet: the draft waits for a person instead of being thrown away.
  const channel = await deps.channels.email().catch((err: unknown) => {
    if (err instanceof ChannelNotConnectedError) return null;
    throw err;
  });
  const auto = policy.autoSendFirstEmails[isInternational(lead0.company.country) ? 'international' : 'india'];
  // A draft a person asked for is always shown to them first, whatever the switch says.
  const needsApproval =
    !channel ||
    !auto ||
    Boolean(opts.requestedById) ||
    violations.length > 0 ||
    (isMock && !channel.isMock);
  const reasons = [
    !channel ? 'Email is not connected yet: connect a mailbox before approving' : null,
    !auto ? 'First emails wait for approval (automatic sending is off)' : opts.requestedById ? 'A person asked for this draft' : null,
    violations.length ? `Guardrails: ${violations.map((v) => v.detail).join('; ')}` : null,
    isMock && !channel?.isMock ? 'Written by the mock AI' : null,
  ].filter(Boolean) as string[];

  const meta: MessageMeta = { kind: 'first_outreach', aiMock: isMock, guardrails: violations, personalisation: draft.personalisation };
  const result = await prisma.$transaction(async (tx) => {
    if (opener) await tx.lead.update({ where: { id: leadId }, data: { openerVariantId: opener.id } });
    const conv = await tx.conversation.create({
      data: { leadId, contactId: contact.id, channel: 'EMAIL', mode: 'AI', status: 'OPEN', subject: draft.subject.slice(0, 200) },
    });
    const message = await tx.message.create({
      data: {
        conversationId: conv.id,
        direction: 'OUTBOUND',
        authorType: 'AI',
        body: draft.body.slice(0, 5_000),
        status: needsApproval ? 'PENDING_APPROVAL' : 'QUEUED',
        idempotencyKey: `first-${leadId}-${contact.id}`,
        agentRunId,
        meta: meta as Prisma.InputJsonValue,
      },
    });
    if (needsApproval) {
      await tx.approval.create({
        data: {
          type: 'FIRST_OUTREACH',
          leadId,
          messageId: message.id,
          payload: { subject: draft.subject, body: draft.body, to: contact.email, contactName: contact.fullName, personalisation: draft.personalisation, violations } as unknown as Prisma.InputJsonValue,
          reason: reasons.join(' · ') || 'Review requested',
          requestedByAgent: 'CONVERSATION',
        },
      });
    }
    if (!lead0.primaryContactId) await tx.lead.update({ where: { id: leadId }, data: { primaryContactId: contact.id } });
    return { conversationId: conv.id, messageId: message.id };
  });
  if (!needsApproval) await deps.outreachQueue.add('send', { messageId: result.messageId }, { jobId: `send-${result.messageId}` });
  return { ...result, needsApproval, violations: violations.length, isMock };
}

/** Drafts a scheduled follow-up in the same thread, or skips it when it no longer makes sense. */
export async function draftFollowUp(deps: OutreachDeps, followUpId: string, agentRunId: string) {
  const { prisma } = deps;
  const fu = await prisma.followUp.findUnique({
    where: { id: followUpId },
    include: { conversation: { include: { messages: { orderBy: { createdAt: 'asc' } }, contact: true } }, lead: { include: { campaign: true, company: { select: { name: true } } } } },
  });
  if (!fu || fu.status !== 'SCHEDULED') return { skipped: `follow-up is ${fu?.status ?? 'gone'}` };
  const conv = fu.conversation;
  const skip = async (reason: string) => {
    await prisma.followUp.update({ where: { id: fu.id }, data: { status: 'SKIPPED', skipReason: reason } });
    return { skipped: reason };
  };
  if (!conv) return skip('no conversation');
  // Auto-replies (out of office) are not a reply from the prospect.
  if (conv.messages.some((m) => m.direction === 'INBOUND' && !(m.meta as { automated?: string } | null)?.automated)) return skip('prospect replied');
  if (conv.mode !== 'AI') return skip(`conversation is ${conv.mode}`);
  if (fu.lead.aiPaused) return skip('AI paused for this lead');
  if (!['CONTACTED', 'QUALIFIED'].includes(fu.lead.stage)) return skip(`lead is ${fu.lead.stage}`);
  if (conv.contact && (await findSuppression(prisma, { email: conv.contact.email }))) return skip('contact suppressed');

  const policy = await deps.ai.settings.get('outreach.policy');
  const isFinal = fu.sequenceStep >= policy.maxFollowUps;
  const { facts, approved, market, playbook } = await gatherContext(deps, fu.leadId, agentRunId);
  const previous = conv.messages.filter((m) => m.direction === 'OUTBOUND' && m.status !== 'REJECTED').map((m, i) => `Email ${i + 1} we sent:\n${m.body}`);
  const input = [
    `Thread subject: ${conv.subject ?? ''}`,
    `This is follow-up ${fu.sequenceStep} of ${policy.maxFollowUps}${isFinal ? ' (FINAL)' : ''}.`,
    market,
    playbook ? `${playbook}\nUse a different pain point than earlier emails.` : '',
    ...previous,
    'Facts about the business:',
    ...facts,
    'Approved material:',
    ...approved,
  ].filter(Boolean).join('\n\n');
  const { draft, violations, isMock } = await draftWithGuardrails(
    deps,
    'outreach.follow_up',
    FOLLOW_UP_INSTRUCTIONS,
    input,
    approved.join('\n'),
    () => ({
      subject: conv.subject ?? '',
      body: `[MOCK — no AI was used; edit before sending]\n\nHi again,\n\n${isFinal ? "I won't follow up after this, but if improving your online orders or website becomes a priority, just reply here." : 'Following up on my earlier note in case it got buried. Happy to share a couple of specific ideas if useful.'}`,
      personalisation: [],
    }),
    { agentRunId, leadId: fu.leadId, campaignId: fu.lead.campaignId ?? undefined },
  );
  const channel = await deps.channels.email();
  const needsApproval = (fu.lead.campaign?.requireApprovalFollowUps ?? false) || violations.length > 0 || (isMock && !channel.isMock);
  const meta: MessageMeta = { kind: 'follow_up', aiMock: isMock, guardrails: violations, followUpId: fu.id };
  const message = await prisma.$transaction(async (tx) => {
    const m = await tx.message.create({
      data: {
        conversationId: conv.id,
        direction: 'OUTBOUND',
        authorType: 'AI',
        body: draft.body.slice(0, 5_000),
        status: needsApproval ? 'PENDING_APPROVAL' : 'QUEUED',
        idempotencyKey: `followup-${fu.id}`,
        agentRunId,
        meta: meta as Prisma.InputJsonValue,
      },
    });
    await tx.followUp.update({ where: { id: fu.id }, data: { status: needsApproval ? 'PENDING_APPROVAL' : 'SCHEDULED', messageId: m.id } });
    if (needsApproval) {
      await tx.approval.create({
        data: {
          type: 'FOLLOW_UP',
          leadId: fu.leadId,
          messageId: m.id,
          payload: { body: draft.body, step: fu.sequenceStep, violations } as unknown as Prisma.InputJsonValue,
          reason: [fu.lead.campaign?.requireApprovalFollowUps ? 'Campaign requires approval for follow-ups' : null, violations.length ? `Guardrails: ${violations.map((v) => v.detail).join('; ')}` : null, isMock && !channel.isMock ? 'Written by the mock AI' : null].filter(Boolean).join(' · ') || 'Review requested',
          requestedByAgent: 'FOLLOW_UP',
        },
      });
    }
    return m;
  });
  if (!needsApproval) await deps.outreachQueue.add('send', { messageId: message.id }, { jobId: `send-${message.id}` });
  return { messageId: message.id, step: fu.sequenceStep, needsApproval, isMock };
}
