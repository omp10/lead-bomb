import { BOT_NAME } from '@appzeto/shared';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AiService, ImageInput } from '@appzeto/ai';
import type { Prisma, PrismaClient } from '@appzeto/database';
import { isMockUrl } from '@appzeto/integrations';
import type { SettingValue } from '@appzeto/shared';
import type { Logger } from 'pino';
import { linkPriority } from '../browser/crawler';
import { type BrowserPool, MOBILE } from '../browser/pool';
import { categoryScores, type MeasuredFinding, runChecks } from './checks';
import { defaultOfferingSlug, interpretAudit } from './interpret';
import { measurePage, type PageMeasurement } from './measure';
import { renderReportHtml } from './report';
import { collectSiteExtras, fixtureGet, loadRobots, mockSiteResolver, networkGet } from './site-extras';

export interface AuditDeps {
  prisma: PrismaClient;
  ai: AiService;
  pool: BrowserPool;
  log: Logger;
  /** Absolute storage directory (screenshots, reports). */
  storageDir: string;
}

export interface AuditInput {
  companyId: string;
  leadId?: string;
  campaignId?: string;
  force?: boolean;
}

export class AuditSkipped extends Error {}

const SEVERITY_CONFIDENCE = { CRITICAL: 0.9, HIGH: 0.8, MEDIUM: 0.6, LOW: 0.4, INFO: 0.3 } as const;

/**
 * Audit agent. Deterministic measurement (Playwright + axe-core + passive HTTP checks)
 * produces CONFIRMED findings; one model call adds a summary, priorities, offering
 * mapping and clearly labelled INFERRED observations. Results are cached per company.
 */
export async function auditCompany(deps: AuditDeps, input: AuditInput, agentRunId: string) {
  const { prisma, ai, pool, log } = deps;
  const company = await prisma.company.findUniqueOrThrow({ where: { id: input.companyId } });
  if (!company.website) return { skipped: 'company has no website' };

  const [cfg, limits] = await Promise.all([ai.settings.get('audit.config'), ai.settings.get('agents.limits')]);

  if (!input.force) {
    const cached = await prisma.websiteAudit.findFirst({
      where: { companyId: company.id, status: 'SUCCEEDED', cacheUntil: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (cached) return { skipped: 'recent audit reused', auditId: cached.id };
  }

  // Reuse the row of a failed/interrupted attempt of this audit instead of piling up rows.
  const recent = await prisma.websiteAudit.findFirst({
    where: { companyId: company.id, status: { in: ['QUEUED', 'RUNNING', 'FAILED'] }, createdAt: { gt: new Date(Date.now() - 3_600_000) } },
    orderBy: { createdAt: 'desc' },
  });
  const audit = recent
    ? await prisma.websiteAudit.update({ where: { id: recent.id }, data: { status: 'RUNNING', startedAt: new Date(), error: null } })
    : await prisma.websiteAudit.create({ data: { companyId: company.id, url: company.website, status: 'RUNNING', startedAt: new Date() } });

  try {
    const result = await performAudit(deps, company, audit.id, input, agentRunId, cfg, limits.navigationTimeoutMs);
    return result;
  } catch (err) {
    const skipped = err instanceof AuditSkipped;
    await prisma.websiteAudit.update({
      where: { id: audit.id },
      data: { status: skipped ? 'SKIPPED' : 'FAILED', error: (err as Error).message.slice(0, 1_000), completedAt: new Date() },
    });
    if (skipped) {
      log.info({ companyId: company.id, reason: (err as Error).message }, 'audit skipped');
      return { skipped: (err as Error).message, auditId: audit.id };
    }
    throw err;
  }
}

async function performAudit(
  deps: AuditDeps,
  company: { id: string; name: string; website: string | null; industry: string | null; profile: Prisma.JsonValue },
  auditId: string,
  input: AuditInput,
  agentRunId: string,
  cfg: SettingValue<'audit.config'>,
  navigationTimeoutMs: number,
) {
  const { prisma, ai, pool } = deps;
  const homeUrl = company.website!;
  const isMockSite = isMockUrl(homeUrl);
  const fixtures = isMockSite ? mockSiteResolver : undefined;
  const get = isMockSite ? fixtureGet : networkGet;
  const origin = new URL(homeUrl).origin;

  const robots = await loadRobots(get, origin);
  if (robots.robots.isAllowed(homeUrl, BOT_NAME) === false) {
    throw new AuditSkipped(robots.found === null ? `robots.txt could not be read (${robots.error ?? 'unknown'}); not auditing` : 'robots.txt disallows the home page');
  }

  // 1. Desktop: home page (+ a few relevant pages), accessibility on each.
  const timeoutMs = Math.max(navigationTimeoutMs, 30_000);
  const pages: PageMeasurement[] = await pool.withContext(
    async (ctx) => {
      const home = await measurePage(ctx, homeUrl, { device: 'desktop', timeoutMs, runAxe: true, screenshot: { maxHeight: cfg.screenshotMaxHeight } });
      if (home.status >= 400 || home.status === 0) throw new Error(`Home page returned HTTP ${home.status}`);
      const homeHost = new URL(home.finalUrl).host;
      const candidates = home.dom.links
        .filter((l) => {
          try {
            const u = new URL(l.href);
            return u.host === homeHost && u.pathname !== new URL(home.finalUrl).pathname && !/\.(pdf|jpe?g|png|zip)$/i.test(u.pathname);
          } catch {
            return false;
          }
        })
        .map((l) => ({ ...l, p: linkPriority(l) }))
        .filter((l) => l.p >= 8 && robots.robots.isAllowed(l.href, BOT_NAME) !== false)
        .sort((a, b) => b.p - a.p);
      const extra: PageMeasurement[] = [];
      const seen = new Set<string>();
      for (const c of candidates) {
        if (extra.length >= cfg.maxPages - 1) break;
        const key = c.href.split('#')[0]!;
        if (seen.has(key)) continue;
        seen.add(key);
        try {
          extra.push(await measurePage(ctx, key, { device: 'desktop', timeoutMs, runAxe: true, screenshot: false }));
        } catch (err) {
          deps.log.debug({ url: key, err: (err as Error).message }, 'audit sub-page failed');
        }
      }
      return [home, ...extra.filter((p) => p.status < 400)];
    },
    { fixtures },
  );
  const home = pages[0]!;

  // 2. Mobile: throttled home page.
  const mobile = await pool
    .withContext(
      (ctx) =>
        measurePage(ctx, home.finalUrl, {
          device: 'mobile',
          timeoutMs: timeoutMs * 2,
          cpuSlowdown: cfg.mobileCpuSlowdown,
          network: cfg.mobileNetwork,
          runAxe: false,
          screenshot: { maxHeight: cfg.screenshotMaxHeight },
        }),
      { device: MOBILE, fixtures },
    )
    .catch((err) => {
      deps.log.warn({ companyId: company.id, err: (err as Error).message }, 'mobile measurement failed');
      return undefined;
    });

  // 3. Site-wide passive checks.
  const links = pages.flatMap((p) => p.dom.links.map((l) => ({ href: l.href, foundOn: p.finalUrl })));
  const extras = await collectSiteExtras(get, home.finalUrl, links, robots, cfg.maxLinksChecked);

  // 4. Deterministic findings.
  const findings: MeasuredFinding[] = runChecks(pages, mobile, extras);

  // 5. Screenshots to disk.
  const dir = path.join(deps.storageDir, 'audits', auditId);
  await mkdir(dir, { recursive: true });
  const shots: { device: 'desktop' | 'mobile'; path: string; url: string }[] = [];
  for (const m of [home, mobile]) {
    if (m?.screenshot) {
      const rel = `audits/${auditId}/${m.device}.jpg`;
      await writeFile(path.join(deps.storageDir, rel), m.screenshot);
      shots.push({ device: m.device, path: rel, url: m.finalUrl });
    }
  }

  // 6. AI interpretation.
  const offerings = await prisma.offering.findMany({ where: { isActive: true }, select: { id: true, slug: true, name: true, summary: true } });
  const images: ImageInput[] =
    cfg.useVision && !ai.isMock
      ? [home.firstScreen, mobile?.firstScreen].filter((b): b is Buffer => Boolean(b)).map((b) => ({ url: `data:image/jpeg;base64,${b.toString('base64')}`, detail: 'low' as const }))
      : [];
  const profile = (company.profile ?? {}) as { summary?: string };
  const interp = await interpretAudit(
    ai,
    findings,
    {
      companyName: company.name,
      industry: company.industry,
      profileSummary: profile.summary && !profile.summary.startsWith('[MOCK') ? profile.summary : null,
      pageText: home.dom.bodyTextSample,
      pageUrl: home.finalUrl,
      aggregatorLinks: extras.aggregatorLinks,
      offerings,
      screenshots: images,
    },
    { agentRunId, leadId: input.leadId, campaignId: input.campaignId },
  );
  const slugToId = new Map(offerings.map((o) => [o.slug, o.id]));
  const offeringFor = new Map(interp.data.offeringByFinding.map((m) => [m.key, m.offeringSlug]));
  const slugOf = (f: MeasuredFinding) => (offeringFor.has(f.key) ? offeringFor.get(f.key)! : defaultOfferingSlug(f, extras.aggregatorLinks, company.industry));
  const top = new Set(interp.data.topFindingKeys);

  const scores = categoryScores(findings); // scores use measured findings only
  const vitals = {
    desktop: home.timing,
    mobile: mobile?.timing,
    mobileConditions: mobile?.conditions ?? null,
  };

  // 7. Persist.
  await prisma.$transaction(async (tx) => {
    await tx.auditFinding.deleteMany({ where: { auditId } });
    await tx.auditFinding.createMany({
      data: [
        ...findings.map((f) => ({
          auditId,
          title: f.title.slice(0, 300),
          category: f.category,
          severity: f.severity,
          basis: 'CONFIRMED' as const,
          evidence: f.evidence.slice(0, 2_000),
          sourceUrl: f.sourceUrl,
          screenshotPath: f.screenshot ? (shots.find((s) => s.device === f.screenshot)?.path ?? null) : null,
          businessImpact: f.businessImpact,
          recommendation: f.recommendation,
          offeringId: slugOf(f) ? (slugToId.get(slugOf(f)!) ?? null) : null,
          confidence: f.confidence,
        })),
        ...interp.data.observations.map((o) => ({
          auditId,
          title: o.title.slice(0, 300),
          category: o.category,
          severity: o.severity,
          basis: 'INFERRED' as const,
          evidence: o.evidence.slice(0, 2_000),
          sourceUrl: home.finalUrl,
          screenshotPath: null,
          businessImpact: o.businessImpact,
          recommendation: o.recommendation,
          offeringId: o.offeringSlug ? (slugToId.get(o.offeringSlug) ?? null) : null,
          confidence: Math.min(o.confidence, 0.7),
        })),
      ],
    });
    const cacheDays = (await ai.settings.get('agents.limits')).auditCacheDays;
    await tx.websiteAudit.update({
      where: { id: auditId },
      data: {
        url: home.finalUrl,
        scores: { method: 'appzeto-lab-v1', ...scores } as Prisma.InputJsonValue,
        coreWebVitals: vitals as unknown as Prisma.InputJsonValue,
        techIndicators: {
          generator: home.dom.generator,
          jquery: home.dom.jqueryVersion,
          thirdPartyHosts: home.network.thirdPartyHosts,
          requests: { desktop: home.network.requests, mobile: mobile?.network.requests ?? null },
          bytes: { desktop: home.network.totalBytes, mobile: mobile?.network.totalBytes ?? null },
          headers: pickHeaders(home.headers),
          robotsTxtFound: extras.robotsTxtFound,
          sitemapFound: extras.sitemapFound,
          aggregatorLinks: extras.aggregatorLinks,
          appStoreLinks: extras.appStoreLinks,
          salesAngle: interp.data.salesAngle,
          topFindingKeys: interp.data.topFindingKeys,
          isMock: interp.isMock,
          fixtureSite: isMockSite,
        } as Prisma.InputJsonValue,
        screenshots: shots as unknown as Prisma.InputJsonValue,
        pagesVisited: pages.map((p) => p.finalUrl),
        summary: interp.data.summary.slice(0, 4_000),
        cacheUntil: new Date(Date.now() + cacheDays * 86_400_000),
        error: null,
      },
    });
    // The most important measured gaps become lead evidence for qualification (stage 5).
    if (input.leadId) {
      // Website-gap evidence always reflects the latest audit: replace, don't accumulate.
      const important = findings.filter((f) => top.has(f.key) || f.severity === 'CRITICAL' || f.severity === 'HIGH').slice(0, 5);
      await tx.evidence.deleteMany({ where: { leadId: input.leadId, kind: 'WEBSITE_GAP' } });
      await tx.evidence.createMany({
        data: important.map((f) => ({
          leadId: input.leadId!,
          kind: 'WEBSITE_GAP' as const,
          title: f.title.slice(0, 300),
          snippet: f.evidence.slice(0, 2_000),
          sourceUrl: f.sourceUrl,
          confidence: SEVERITY_CONFIDENCE[f.severity],
        })),
      });
    }
  });

  // 8. Report (HTML always; PDF best effort).
  const persisted = await prisma.auditFinding.findMany({ where: { auditId }, include: { offering: { select: { name: true } } } });
  const keyByTitle = new Map(findings.map((f) => [f.title.slice(0, 300), f.key]));
  const html = renderReportHtml({
    preparedBy: (await ai.settings.get('company.profile')).name,
    companyName: company.name,
    url: home.finalUrl,
    auditedAt: new Date(),
    isMock: interp.isMock,
    summary: interp.data.summary,
    scores,
    vitals: { desktop: home.timing, mobile: mobile?.timing },
    mobileConditions: mobile ? `${mobile.conditions.cpuSlowdown}x CPU slowdown and ${mobile.conditions.network === 'none' ? 'no network throttling' : `${mobile.conditions.network} network throttling`}` : 'no mobile run',
    pagesVisited: pages.map((p) => p.finalUrl),
    findings: persisted.map((f) => ({
      title: f.title,
      category: f.category,
      severity: f.severity,
      basis: f.basis,
      evidence: f.evidence,
      businessImpact: f.businessImpact,
      recommendation: f.recommendation,
      sourceUrl: f.sourceUrl,
      offeringName: f.offering?.name ?? null,
      top: top.has(keyByTitle.get(f.title) ?? ''),
    })),
    screenshots: [home, mobile].filter((m): m is PageMeasurement => Boolean(m?.screenshot)).map((m) => ({ label: m.device === 'mobile' ? 'Mobile' : 'Desktop', jpeg: m.screenshot! })),
  });
  const reportRel = `audits/${auditId}/report.html`;
  await writeFile(path.join(deps.storageDir, reportRel), html, 'utf8');
  let pdf = false;
  try {
    const buf = await pool.withContext(async (ctx) => {
      const page = await ctx.newPage();
      await page.setContent(html, { waitUntil: 'load', timeout: 30_000 });
      return page.pdf({ format: 'A4', printBackground: true, margin: { top: '12mm', bottom: '12mm', left: '10mm', right: '10mm' } });
    });
    await writeFile(path.join(deps.storageDir, `audits/${auditId}/report.pdf`), buf);
    pdf = true;
  } catch (err) {
    deps.log.warn({ auditId, err: (err as Error).message }, 'PDF report failed; HTML report is available');
  }
  // Only now is the audit complete: findings, screenshots and report all exist.
  await prisma.websiteAudit.update({ where: { id: auditId }, data: { reportPath: reportRel, status: 'SUCCEEDED', completedAt: new Date() } });

  return {
    auditId,
    pages: pages.length,
    mobile: Boolean(mobile),
    findings: findings.length,
    observations: interp.data.observations.length,
    scores,
    pdf,
    isMock: interp.isMock,
  };
}

function pickHeaders(h: Record<string, string>) {
  const keep = ['server', 'x-powered-by', 'content-encoding', 'cache-control', 'strict-transport-security', 'content-security-policy', 'x-content-type-options', 'x-frame-options', 'cf-cache-status', 'via'];
  return Object.fromEntries(keep.filter((k) => h[k]).map((k) => [k, h[k]!.slice(0, 200)]));
}
