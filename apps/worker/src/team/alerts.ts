import type { AiService } from '@appzeto/ai';
import { daySummary, describeDay, handOnOrder, hotAlertAnswered, type PrismaClient, teamMember } from '@appzeto/database';
import { awake, localDayHour } from '@appzeto/shared';
import type { Logger } from 'pino';
import type { ChannelProvider } from '../messaging/channels';

export interface TeamDeps {
  prisma: PrismaClient;
  ai: AiService;
  log: Logger;
  channels: ChannelProvider;
  env?: { API_PUBLIC_URL?: string };
}

const minutes = (n: number) => new Date(Date.now() + n * 60_000);
/** Template values may not contain line breaks or long runs of spaces. */
const flat = (s: string, max = 200) => s.replace(/\s+/g, ' ').trim().slice(0, max);
export const panelLink = (deps: Pick<TeamDeps, 'env'>, path: string) => `${deps.env?.API_PUBLIC_URL?.replace(/\/+$/, '') ?? ''}${path}`;

/** One approved template to one person's WhatsApp. Returns false when that is not possible; the app notification is always there. */
async function whatsappTemplate(deps: TeamDeps, to: string | null, template: string | null, language: string, params: string[]) {
  if (!to || !template) return false;
  try {
    const wa = await deps.channels.whatsapp();
    await wa.sendTemplate(to, template, language, params.map((p) => flat(p)));
    return true;
  } catch (err) {
    deps.log.warn({ err: (err as Error).message }, 'team WhatsApp message failed');
    return false;
  }
}

/**
 * Starts the clock on an ultra-hot lead. The first person (owner, else the desk's first) is
 * told; `handOnTick` moves it to the next person when nobody responds in time.
 * Numbers that already got the team alert are not messaged twice.
 */
export async function openHotAlert(deps: TeamDeps, a: { leadId: string; conversationId: string; companyName: string; quote: string; alreadyTold: string[] }) {
  const { prisma } = deps;
  const cfg = await deps.ai.settings.get('alerts.config');
  const [first] = await handOnOrder(prisma, a.leadId);
  if (!first) return null;
  await prisma.hotAlert.updateMany({ where: { leadId: a.leadId, status: 'OPEN' }, data: { status: 'ANSWERED', closedAt: new Date() } });
  await prisma.lead.updateMany({ where: { id: a.leadId, assignedToId: null }, data: { assignedToId: first } });
  const alert = await prisma.hotAlert.create({
    data: { leadId: a.leadId, conversationId: a.conversationId, notifiedIds: [first], nextAt: minutes(cfg.handOnMinutes || 24 * 60), ...(cfg.handOnMinutes ? {} : { status: 'ANSWERED', closedAt: new Date() }) },
  });
  const person = await teamMember(prisma, { id: first });
  if (person?.phoneE164 && !a.alreadyTold.includes(person.phoneE164)) {
    await whatsappTemplate(deps, person.phoneE164, cfg.whatsappTemplate, cfg.templateLanguage, [a.companyName, a.quote.slice(0, 120), panelLink(deps, `/inbox/${a.conversationId}`)]);
  }
  return alert;
}

/** Every minute: alerts nobody answered go to the next person, with the lead; after the last one it returns to the first. */
export async function handOnTick(deps: TeamDeps) {
  const { prisma } = deps;
  const due = await prisma.hotAlert.findMany({
    where: { status: 'OPEN', nextAt: { lte: new Date() } },
    orderBy: { nextAt: 'asc' },
    take: 50,
    include: { lead: { select: { assignedToId: true, ultraHotReason: true, company: { select: { name: true } } } } },
  });
  const out = { answered: 0, handedOn: 0, missed: 0 };
  if (!due.length) return out;
  const cfg = await deps.ai.settings.get('alerts.config');
  for (const a of due) {
    if (await hotAlertAnswered(prisma, a)) {
      await prisma.hotAlert.update({ where: { id: a.id }, data: { status: 'ANSWERED', closedAt: new Date() } });
      out.answered++;
      continue;
    }
    const people = (await Promise.all((await handOnOrder(prisma, a.leadId)).filter((id) => !a.notifiedIds.includes(id)).map((id) => teamMember(prisma, { id })))).filter((p) => p !== null);
    const next = people.find((p) => awake(p.timezone));
    if (people.length && !next) {
      // Everyone left is off for the night: try again later instead of waking them or giving up.
      await prisma.hotAlert.update({ where: { id: a.id }, data: { nextAt: minutes(15) } });
      continue;
    }
    const link = a.conversationId ? `/inbox/${a.conversationId}` : `/leads/${a.leadId}`;
    const name = a.lead.company.name;
    // Claimed on the old nextAt so two workers never hand the same lead on twice.
    const claim = (data: object) => prisma.hotAlert.updateMany({ where: { id: a.id, status: 'OPEN', nextAt: a.nextAt }, data });
    if (!next) {
      if (!(await claim({ status: 'MISSED', closedAt: new Date() })).count) continue;
      const first = a.notifiedIds[0]!;
      await prisma.lead.update({ where: { id: a.leadId }, data: { assignedToId: first } });
      await prisma.notification.createMany({ data: a.notifiedIds.map((userId) => ({ userId, type: 'lead.missed', title: `Nobody has answered ${name} yet`.slice(0, 200), body: `They wanted to buy: "${a.lead.ultraHotReason ?? ''}". Everyone has been told; please call them.`, link })) });
      out.missed++;
      continue;
    }
    if (!(await claim({ notifiedIds: { push: next.id }, nextAt: minutes(cfg.handOnMinutes || 15) })).count) continue;
    const previous = a.lead.assignedToId;
    await prisma.lead.update({ where: { id: a.leadId }, data: { assignedToId: next.id } });
    await prisma.notification.createMany({
      data: [
        { userId: next.id, type: 'lead.handed_on', title: `🔥 ${name} is waiting: now yours`.slice(0, 200), body: `They wrote: "${a.lead.ultraHotReason ?? ''}". Nobody has responded yet, so the lead is now with you.`, link },
        ...(previous && previous !== next.id ? [{ userId: previous, type: 'lead.handed_on', title: `${name} was passed to ${next.name}`.slice(0, 200), body: 'Nobody responded in time.', link }] : []),
      ],
    });
    await prisma.auditLog.create({ data: { actorType: 'SYSTEM', action: 'lead.handed_on', entityType: 'Lead', entityId: a.leadId, metadata: { from: previous, to: next.id } } });
    await whatsappTemplate(deps, next.phoneE164, cfg.whatsappTemplate, cfg.templateLanguage, [name, `Waiting for a person: ${a.lead.ultraHotReason ?? ''}`.slice(0, 150), panelLink(deps, link)]);
    out.handedOn++;
  }
  return out;
}

/** Each salesperson's day, once, at the chosen hour on their own clock (or up to 3 hours late after downtime). */
export async function morningReports(deps: TeamDeps) {
  const { prisma } = deps;
  const cfg = await deps.ai.settings.get('alerts.config');
  if (!cfg.morningReport) return { sent: 0 };
  const users = await prisma.user.findMany({ where: { isActive: true, OR: [{ isSalesRep: true }, { phoneE164: { not: null } }] }, select: { id: true, timezone: true, lastReportOn: true } });
  let sent = 0;
  for (const u of users) {
    const { day, hour } = localDayHour(u.timezone);
    if (hour < cfg.reportHour || hour >= cfg.reportHour + 3 || u.lastReportOn === day) continue;
    const claimed = await prisma.user.updateMany({ where: { id: u.id, OR: [{ lastReportOn: null }, { lastReportOn: { not: day } }] }, data: { lastReportOn: day } });
    if (!claimed.count) continue;
    const person = await teamMember(prisma, { id: u.id });
    if (!person) continue;
    const { short, lines } = describeDay(await daySummary(prisma, person), person.timezone);
    await prisma.notification.create({ data: { userId: u.id, type: 'report.morning', title: `Today: ${short}`.slice(0, 200), body: lines.join('\n').slice(0, 1_000) || 'Nothing urgent this morning.', link: '/' } });
    await whatsappTemplate(deps, person.phoneE164, cfg.reportTemplate, cfg.templateLanguage, [person.name.split(/\s+/)[0] ?? person.name, short, panelLink(deps, '/')]);
    sent++;
  }
  return { sent };
}
