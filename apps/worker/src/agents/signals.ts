import { applyLeadScore, emitEvent, notifyLeadOwners } from '@appzeto/database';
import { detectLanguage, isInternational, messageSignals, type Signals, type StoredSignals, UNKNOWN_SIGNALS } from '@appzeto/shared';
import { openHotAlert, panelLink } from '../team/alerts';
import type { ConversationDeps } from './conversation';

const ULTRA_REALERT_MS = 24 * 3_600_000;

/**
 * Runs on every prospect message, before any AI: remembers the language they write in and
 * catches buying signals. An ultra-hot message raises the lead's intent at once, marks it
 * "ultra-hot" and alerts the owners (in the app, and on WhatsApp when a template is set).
 */
export async function onProspectMessage(
  deps: Pick<ConversationDeps, 'prisma' | 'ai' | 'log' | 'channels' | 'env'>,
  m: { leadId: string; companyName: string; contactId: string | null; conversationId: string; text: string },
) {
  const { prisma } = deps;
  const lang = detectLanguage(m.text);
  if (m.contactId && lang.confidence >= 0.5) {
    await prisma.contact.update({ where: { id: m.contactId }, data: { language: lang.language } }).catch(() => undefined);
  }

  const cfg = await deps.ai.settings.get('conversation.signals');
  const sig = messageSignals(m.text, cfg);
  if (!sig.level) return { language: lang.language, level: null };

  const quote = m.text.replace(/\s+/g, ' ').trim().slice(0, 200);
  const [qcfg, scoring, current, lead] = await Promise.all([
    deps.ai.settings.get('qualification.config'),
    deps.ai.settings.get('scoring.config'),
    prisma.leadScore.findUnique({ where: { leadId: m.leadId }, select: { signals: true } }),
    prisma.lead.findUniqueOrThrow({ where: { id: m.leadId }, select: { ultraHotAt: true, company: { select: { country: true } } } }),
  ]);
  const stored = current?.signals as StoredSignals | null;
  const ai: Signals = structuredClone(stored?.ai ?? UNKNOWN_SIGNALS);
  const raise = (dim: keyof Signals, level: 'medium' | 'high') => {
    const order = ['unknown', 'none', 'low', 'medium', 'high'];
    if (order.indexOf(ai[dim].level) < order.indexOf(level)) ai[dim] = { level, confidence: 0.9, evidence: [`Prospect wrote: "${quote}"`] };
  };
  raise('intent', sig.level === 'ultra' ? 'high' : 'medium');
  if (sig.budget) raise('budget', 'medium');
  if (sig.urgency) raise('urgency', 'high');
  if (sig.level === 'ultra') raise('need', 'high');

  await prisma.$transaction((tx) =>
    applyLeadScore(tx, {
      leadId: m.leadId,
      aiSignals: ai,
      isMock: stored?.isMock ?? false,
      reason: `${sig.level === 'ultra' ? 'Ultra-hot' : 'Interested'} message: "${quote.slice(0, 120)}"`,
      config: scoring,
      rules: { minTemperature: qcfg.minTemperature, minFitScore: qcfg.minFitScore, notifyOn: qcfg.notifyOn },
    }),
  );
  if (sig.level !== 'ultra') return { language: lang.language, level: sig.level };

  const fresh = !lead.ultraHotAt || Date.now() - lead.ultraHotAt.getTime() > ULTRA_REALERT_MS;
  await prisma.lead.update({ where: { id: m.leadId }, data: { ultraHotAt: new Date(), ultraHotReason: quote, nextActionAt: new Date() } });
  if (!fresh) return { language: lang.language, level: sig.level };

  const link = `/inbox/${m.conversationId}`;
  await notifyLeadOwners(prisma, m.leadId, { type: 'lead.ultra_hot', title: `🔥 ${m.companyName} wants to buy: call now`, body: `They wrote: "${quote}"`, link });
  const told = await alertTeamOnWhatsApp(deps, [m.companyName, quote.slice(0, 120), panelLink(deps, link)], lead.company.country);
  // A person has to respond within minutes, or the lead goes to the next one.
  await openHotAlert(deps, { leadId: m.leadId, conversationId: m.conversationId, companyName: m.companyName, quote, alreadyTold: told }).catch((err) => deps.log.warn({ err: (err as Error).message }, 'hand-on could not start'));
  await emitEvent(prisma, 'lead.ultra_hot', m.leadId, { message: quote, conversationId: m.conversationId });
  return { language: lang.language, level: sig.level };
}

/** WhatsApp alert to the team numbers in alerts.config, through an approved utility template only. Returns the numbers reached. */
export async function alertTeamOnWhatsApp(deps: Pick<ConversationDeps, 'ai' | 'log' | 'channels'>, params: [string, string, string], country?: string | null) {
  const a = await deps.ai.settings.get('alerts.config');
  // The International desk can have its own numbers; without them everyone gets the alert.
  const numbers = isInternational(country) && a.internationalNumbers.length ? a.internationalNumbers : a.whatsappNumbers;
  if (!a.whatsappTemplate || !numbers.length) return [];
  const wa = await deps.channels.whatsapp().catch(() => null);
  if (!wa) return [];
  const sent: string[] = [];
  for (const to of numbers) {
    try {
      await wa.sendTemplate(to, a.whatsappTemplate, a.templateLanguage, params.map((p) => p.replace(/[\n\t]+/g, ' ').replace(/ {4,}/g, ' ').slice(0, 200)));
      sent.push(to);
    } catch (err) {
      deps.log.warn({ err: (err as Error).message }, 'team WhatsApp alert failed');
    }
  }
  return sent;
}
