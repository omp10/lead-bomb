import { liveVariants, type PrismaClient, testResults } from '@appzeto/database';
import { decideWinner, demoSegment, PERMISSIONS, pickVariant, sendSlots, TESTED_DEMO_KINDS, type TestsConfig, windowForSlot } from '@appzeto/shared';
import type { Logger } from 'pino';

interface Window {
  timezone: string;
  days: number[];
  startHour: number;
  endHour: number;
}

/**
 * Send-time test for first emails: each lead gets one two-hour slot inside the allowed send
 * window and keeps it. Returns the narrowed window, or the window unchanged when there is
 * nothing to test.
 */
export async function sendTimeWindow<W extends Window>(prisma: PrismaClient, cfg: TestsConfig, lead: { id: string; sendTimeVariantId: string | null }, market: string, window: W): Promise<{ window: W; slot: string | null }> {
  const none = { window, slot: null };
  if (!cfg.sendTimes) return none;
  const slots = sendSlots(window);
  if (slots.length < 2) return none;
  const live = await liveVariants(prisma, 'SEND_TIME', market, slots);
  if (!live.length) return none;
  let variant = live.find((v) => v.id === lead.sendTimeVariantId) ?? null;
  if (!variant) {
    // Balance on leads assigned, not sent: many first emails can be waiting for their slot.
    const counts = await prisma.lead.groupBy({ by: ['sendTimeVariantId'], where: { sendTimeVariantId: { in: live.map((v) => v.id) } }, _count: { _all: true } });
    const assigned = new Map(counts.map((c) => [c.sendTimeVariantId, c._count._all]));
    variant = pickVariant(live.map((v) => ({ ...v, sent: assigned.get(v.id) ?? 0 })));
    if (!variant) return none;
    await prisma.lead.update({ where: { id: lead.id }, data: { sendTimeVariantId: variant.id } });
  }
  const narrowed = windowForSlot(window, variant.value);
  return narrowed ? { window: narrowed, slot: variant.value } : none;
}

interface Demo {
  id: string;
  kind: string;
  desk: string;
  offeringSlugs: string[];
}

/**
 * Demo test: where two or more demos could replace each other (two videos of the same
 * product), the agent is offered only one of them for this lead. A demo the lead already
 * received always stays on the list, and everything else is untouched.
 */
export async function demosForLead<D extends Demo>(prisma: PrismaClient, cfg: TestsConfig, agentKey: string | null | undefined, demos: D[], alreadySent: ReadonlySet<string>): Promise<D[]> {
  if (!cfg.demos) return demos;
  const groups = new Map<string, D[]>();
  for (const d of demos) if (TESTED_DEMO_KINDS.includes(d.kind)) groups.set(demoSegment(agentKey, d), [...(groups.get(demoSegment(agentKey, d)) ?? []), d]);
  const hidden = new Set<string>();
  let results: Awaited<ReturnType<typeof testResults>> | null = null;
  for (const [segment, group] of groups) {
    if (group.length < 2) continue;
    const sent = group.filter((d) => alreadySent.has(d.id));
    let keep = sent.map((d) => d.id);
    if (!keep.length) {
      const live = await liveVariants(prisma, 'DEMO', segment, group.map((d) => d.id));
      results ??= await testResults(prisma);
      const pick = pickVariant(live.map((v) => ({ id: v.id, value: v.value, sent: results!.get(v.id)?.sent ?? 0 })));
      if (!pick) continue;
      keep = [pick.value];
    }
    for (const d of group) if (!keep.includes(d.id)) hidden.add(d.id);
  }
  return demos.filter((d) => !hidden.has(d.id));
}

export async function notifyAdmins(prisma: PrismaClient, n: { type: string; title: string; body: string; link: string }) {
  const admins = await prisma.user.findMany({ where: { isActive: true, role: { permissions: { some: { permission: { key: PERMISSIONS.SETTINGS_MANAGE } } } } }, select: { id: true } });
  if (admins.length) await prisma.notification.createMany({ data: admins.map((u) => ({ userId: u.id, ...n, body: n.body.slice(0, 2_000) })) });
  return admins.length;
}

/** Weekly, with the opener review: keep clear winners and retire the losers. The next untried option joins by itself. */
export async function reviewTests(deps: { prisma: PrismaClient; log: Logger }) {
  const { prisma, log } = deps;
  const [live, results, assets] = await Promise.all([
    prisma.testVariant.findMany({ where: { status: { in: ['ACTIVE', 'WINNER'] } }, orderBy: { createdAt: 'asc' } }),
    testResults(prisma),
    prisma.demoAsset.findMany({ select: { id: true, title: true, isActive: true } }),
  ]);
  const asset = new Map(assets.map((a) => [a.id, a]));
  const groups = new Map<string, typeof live>();
  for (const v of live) {
    if (v.kind === 'DEMO' && !asset.get(v.value)?.isActive) continue;
    const key = `${v.kind}|${v.segment}`;
    groups.set(key, [...(groups.get(key) ?? []), v]);
  }
  const decided: string[] = [];
  for (const vs of groups.values()) {
    if (vs.length < 2) continue;
    const [a, b] = vs.slice(-2) as [(typeof live)[number], (typeof live)[number]];
    const [ra, rb] = [results.get(a.id), results.get(b.id)];
    const verdict = ra && rb ? decideWinner(ra, rb) : null;
    if (!verdict) continue;
    const now = new Date();
    await prisma.$transaction([
      prisma.testVariant.update({ where: { id: verdict.winner }, data: { status: 'WINNER', decidedAt: now } }),
      prisma.testVariant.update({ where: { id: verdict.loser }, data: { status: 'RETIRED', decidedAt: now } }),
    ]);
    const w = verdict.winner === a.id ? a : b;
    decided.push(w.kind === 'DEMO' ? `Demo "${asset.get(w.value)?.title}" kept. ${verdict.reason.replace('Reply rate', 'Opened by')}` : `First emails to ${w.segment}: ${w.value.replace('-', ':00 to ')}:00 kept. ${verdict.reason}`);
  }
  if (decided.length) await notifyAdmins(prisma, { type: 'learning.test_winner', title: `Send time and demo tests: ${decided.length} winner${decided.length === 1 ? '' : 's'} kept`, body: decided.join('\n'), link: '/teach' });
  log.info({ segments: groups.size, decided: decided.length }, 'send time and demo review done');
  return { segments: groups.size, decided };
}

const STALE_BACKUP_MS = 36 * 3_600_000;

/** backup.sh records each run. Admins are told when one failed or none ran for 36 hours. */
export async function checkBackups(prisma: PrismaClient) {
  const s = (await prisma.systemSetting.findUnique({ where: { key: 'backup.status' } }))?.value as { at?: string; ok?: boolean; step?: string } | undefined;
  if (!s?.at) return { skipped: 'no backup recorded yet' };
  const stale = Date.now() - new Date(s.at).getTime() > STALE_BACKUP_MS;
  if (s.ok && !stale) return { ok: true };
  await notifyAdmins(prisma, {
    type: 'system.backup',
    title: s.ok ? 'No backup for more than 36 hours' : 'The last backup failed',
    body: `${s.ok ? `Last backup: ${s.at}.` : `It stopped at: ${s.step ?? 'unknown step'} (${s.at}).`} Check /var/log/appzeto-backup.log on the server.`,
    link: '/settings/integrations',
  });
  return { ok: false, stale };
}
