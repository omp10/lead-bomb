import { randomBytes, randomUUID } from 'node:crypto';
import { daySummary, describeDay, hotSelect, hotWhere, type Prisma, type TeamMember, visibleLeads } from '@appzeto/database';
import { DEMO_KIND_LABEL, inWhatsAppServiceWindow, isInternational, JOB_PRIORITY, matchDemos, parseTeamCommand, PERMISSIONS } from '@appzeto/shared';
import type { Queue } from 'bullmq';
import { panelLink, type TeamDeps } from './alerts';

type Deps = TeamDeps & { outreachQueue: Queue };

const HELP = [
  'You can send:',
  '• take over (you handle the chat)',
  '• pause / resume (the AI)',
  '• send the food demo',
  '• hot (hot leads)',
  '• today (your day)',
  'Add a name to pick a lead: "take over Spice Route". Without a name I use your latest alert.',
].join('\n');

const conversationSelect = {
  id: true, channel: true, mode: true, status: true, lastInboundAt: true, humanOwnerId: true, leadId: true,
  contact: { select: { id: true, consentStatus: true } },
  lead: { select: { id: true, company: { select: { name: true, city: true, country: true } } } },
} satisfies Prisma.ConversationSelect;

/** The chat a command is about: by company name, or the last alert this person got. Never a guess between two. */
async function findChat(deps: Deps, me: TeamMember, target: string | null) {
  const { prisma } = deps;
  const scope = visibleLeads(me);
  const newest = { orderBy: { lastMessageAt: { sort: 'desc' as const, nulls: 'last' as const } }, select: conversationSelect };
  if (!target) {
    const alert = await prisma.hotAlert.findFirst({ where: { notifiedIds: { has: me.id }, createdAt: { gte: new Date(Date.now() - 48 * 3_600_000) }, lead: { is: scope } }, orderBy: { createdAt: 'desc' } });
    if (!alert) return { error: 'Which lead? Add the company name, for example: take over Spice Route' };
    const chat = await prisma.conversation.findFirst({ where: { ...(alert.conversationId ? { id: alert.conversationId } : {}), leadId: alert.leadId }, ...newest });
    return chat ? { chat } : { error: 'That lead has no conversation yet.' };
  }
  const leads = await prisma.lead.findMany({ where: { AND: [scope], company: { name: { contains: target, mode: 'insensitive' } }, conversations: { some: {} } }, take: 6, orderBy: { updatedAt: 'desc' }, select: { id: true, company: { select: { name: true, city: true } } } });
  const exact = leads.filter((l) => l.company.name.toLowerCase() === target.toLowerCase());
  const found = exact.length === 1 ? exact : leads;
  if (!found.length) return { error: `I found no conversation with "${target}" among your leads.` };
  if (found.length > 1) return { error: `Which one?\n${found.map((l) => `• ${l.company.name}${l.company.city ? `, ${l.company.city}` : ''}`).join('\n')}` };
  return { chat: (await prisma.conversation.findFirst({ where: { leadId: found[0]!.id }, ...newest }))! };
}

/**
 * Runs one WhatsApp instruction from a registered team number and returns the reply text.
 * The sender's own permissions apply, exactly as in the panel, and every action is logged.
 */
export async function runTeamCommand(deps: Deps, me: TeamMember, text: string): Promise<string> {
  const { prisma } = deps;
  const cmd = parseTeamCommand(text);
  const log = (action: string, entityId: string, metadata: Record<string, unknown> = {}) =>
    prisma.auditLog.create({ data: { actorType: 'USER', actorUserId: me.id, action, entityType: 'Conversation', entityId, metadata: { via: 'whatsapp', ...metadata } as Prisma.InputJsonValue } });

  if (cmd.kind === 'help') return HELP;
  if (cmd.kind === 'today') {
    const { short, lines } = describeDay(await daySummary(prisma, me), me.timezone);
    return [`Today: ${short}`, ...lines].join('\n');
  }
  if (cmd.kind === 'hot') {
    const hot = await prisma.lead.findMany({ where: hotWhere(visibleLeads(me)), orderBy: [{ ultraHotAt: { sort: 'desc', nulls: 'last' } }, { totalScore: { sort: 'desc', nulls: 'last' } }], take: 8, select: hotSelect });
    return hot.length ? hot.map((l) => `• ${l.company.name}${l.company.city ? `, ${l.company.city}` : ''}${l.company.phone ? ` ${l.company.phone}` : ''}${l.ultraHotReason ? `: "${l.ultraHotReason.slice(0, 80)}"` : ''}`).join('\n') : 'No hot leads right now.';
  }

  if (!me.permissions.includes(PERMISSIONS.CONVERSATIONS_REPLY)) return 'Your account may not act on conversations. Ask an administrator.';
  const { chat, error } = await findChat(deps, me, cmd.target);
  if (!chat) return error!;
  const name = chat.lead.company.name;
  const link = panelLink(deps, `/inbox/${chat.id}`);
  const others = chat.mode === 'HUMAN' && chat.humanOwnerId && chat.humanOwnerId !== me.id && !me.permissions.includes(PERMISSIONS.CONVERSATIONS_TAKEOVER);
  if (others) return `A colleague is handling ${name}.`;

  switch (cmd.kind) {
    case 'take_over':
      await prisma.$transaction([
        prisma.conversation.update({ where: { id: chat.id }, data: { mode: 'HUMAN', humanOwnerId: me.id } }),
        prisma.lead.update({ where: { id: chat.leadId }, data: { assignedToId: me.id } }),
        prisma.hotAlert.updateMany({ where: { leadId: chat.leadId, status: 'OPEN' }, data: { status: 'ANSWERED', closedAt: new Date() } }),
      ]);
      await log('conversation.takeover', chat.id, { previousMode: chat.mode, previousOwner: chat.humanOwnerId });
      return `${name} is yours. The AI has stopped replying. Answer here: ${link}`;
    case 'pause':
      await prisma.conversation.update({ where: { id: chat.id }, data: { mode: 'PAUSED' } });
      await log('conversation.pause', chat.id);
      return `Paused ${name}. Nothing more is sent until you send: resume ${name}`;
    case 'resume':
      if (chat.status === 'CLOSED') return `The conversation with ${name} is closed, so it cannot be resumed.`;
      await prisma.conversation.update({ where: { id: chat.id }, data: { mode: 'AI', humanOwnerId: null } });
      await log('conversation.release_to_ai', chat.id);
      return `The AI is handling ${name} again.`;
    case 'send_demo': {
      if (chat.mode === 'PAUSED' || chat.status === 'CLOSED') return `The conversation with ${name} is ${chat.mode === 'PAUSED' ? 'paused' : 'closed'}, so I did not send anything.`;
      if (chat.contact?.consentStatus === 'WITHDRAWN') return `${name} asked not to be contacted, so I did not send anything.`;
      // Outside the window WhatsApp only allows templates, which cannot carry the demo link.
      if (chat.channel === 'WHATSAPP' && !inWhatsAppServiceWindow(chat.lastInboundAt)) return `${name} last wrote more than 24 hours ago, so WhatsApp does not allow a demo link now. Call them or email it.`;
      const base = deps.env?.API_PUBLIC_URL?.replace(/\/+$/, '');
      if (!base) return 'Demo links are not set up on this server.';
      const desk = isInternational(chat.lead.company.country) ? 'INTERNATIONAL' : 'INDIA';
      const demos = await prisma.demoAsset.findMany({ where: { isActive: true, desk: { in: ['ALL', desk] } }, orderBy: { sortOrder: 'asc' }, take: 100 });
      const match = matchDemos(cmd.demo, demos);
      if (!match.length) return demos.length ? `I have no demo called "${cmd.demo}". Available:\n${demos.slice(0, 10).map((d) => `• ${d.title}`).join('\n')}` : 'There are no demos in the library yet.';
      if (match.length > 1) return `Which demo?\n${match.slice(0, 10).map((d) => `• ${d.title}`).join('\n')}`;
      const demo = match[0]!;
      const existing = await prisma.demoLink.findFirst({ where: { leadId: chat.leadId, assetId: demo.id }, select: { token: true } });
      const token = existing?.token ?? randomBytes(18).toString('base64url');
      const message = await prisma.$transaction(async (tx) => {
        if (!existing) await tx.demoLink.create({ data: { token, assetId: demo.id, leadId: chat.leadId, conversationId: chat.id } });
        return tx.message.create({
          data: { conversationId: chat.id, direction: 'OUTBOUND', authorType: 'HUMAN', status: 'QUEUED', idempotencyKey: `human-${randomUUID()}`, body: `${DEMO_KIND_LABEL[demo.kind] ?? 'Demo'}: ${demo.title}\n${base}/api/v1/d/${token}`, meta: { kind: 'human', authorUserId: me.id, via: 'whatsapp-command', attachDemoIds: [demo.id] } },
        });
      });
      await deps.outreachQueue.add('send', { messageId: message.id }, { jobId: `send-${message.id}`, priority: JOB_PRIORITY.CONVERSATION });
      await log('conversation.human_reply', chat.id, { messageId: message.id, demoId: demo.id });
      return `Sending "${demo.title}" to ${name}.`;
    }
  }
}
