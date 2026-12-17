import { type AiService, UNTRUSTED_CONTENT_POLICY, wrapUntrusted } from '@appzeto/ai';
import { type EvidenceKind, type PrismaClient, upsertCompanyAndLead } from '@appzeto/database';
import { countryCode, type DiscoveryProvider, type DiscoveryQuery, type DiscoveryResult, type InstagramClient, instagramUsername, profileSnippet } from '@appzeto/integrations';
import { agentEnabledFor } from '@appzeto/database';
import { companyDedupeKey, companyHosts, competitorType, countrySpellings, excludedBusiness, EXPANSION_WORDING, HOME_COUNTRY, isInternational, isNonCompanyDomain, marketSwitchFor, nextCities, playbookBrief, playbookQueries, registrableDomain, withoutCompetitorSearches } from '@appzeto/shared';
import type { Logger } from 'pino';
import { z } from 'zod';
import { QuotaExceededError, type SearchGate } from './search-gate';

const queriesSchema = z.object({
  queries: z.array(z.object({ query: z.string(), kind: z.enum(['web', 'news', 'places']), rationale: z.string() })),
});

const classificationSchema = z.object({
  items: z.array(
    z.object({
      index: z.number().int(),
      isProspect: z.boolean(),
      isCompetitor: z.boolean(),
      companyName: z.string().nullable(),
      industry: z.string().nullable(),
      city: z.string().nullable(),
      country: z.string().nullable(),
      intent: z.enum(['none', 'low', 'medium', 'high']),
      signal: z.string(),
      reason: z.string(),
    }),
  ),
});
type Classified = z.infer<typeof classificationSchema>['items'][number];

const INTENT_RANK = { none: 0, low: 1, medium: 2, high: 3 } as const;

const QUERY_INSTRUCTIONS = `You plan web searches that find businesses likely to need what {{company}} sells right now. {{company}} is {{about}}.
Prefer buying-intent searches over generic lists: launches, expansions, hiring for the work {{company}} does, looking for a supplier or partner, complaints about what they use today, businesses relying on middlemen or aggregators.
Use "places" queries for local business types in a city (e.g. "restaurant chains in Indore"), "news" for announcements, "web" for everything else.
Never search for businesses that sell what {{company}} sells (its competitors), and avoid wordings that mostly return them, such as "app developer in Indore".
A "places" query is only a type of business and a city, the way people type it into Google Maps ("steel manufacturer Surat"): no words about software, apps, hiring or needs.
Never look for startups, software or IT companies.
Each query must be different from the recent ones listed. Keep queries short and natural.`;

const CLASSIFY_INSTRUCTIONS = `You screen search results for the sales team of {{company}}, {{about}}.
${UNTRUSTED_CONTENT_POLICY}
For each numbered result decide:
- isProspect: is this about one specific real business (not a list, directory page, article about an industry, or job board)?
- isCompetitor: does this business itself sell what {{company}} sells (for example as an agency, developer or supplier of the same products or services)? Its own advertising ("launch your app with us") is selling, not a buying signal.
- companyName: the business named, or null.
- intent: evidence that the business needs what {{company}} sells now. high = explicitly launching/hiring/seeking a partner; medium = expansion, relying on third parties, manual processes; low = a fitting business with no explicit signal; none = not relevant.
- signal: one short sentence quoting or paraphrasing the evidence. reason: why.
Never invent facts not in the result.`;

/** Template queries for mock AI: every industry × place combination of the allowed kinds, skipping recent ones. */
export function mockQueries(campaign: { industries: string[]; cities: string[]; countries: string[] }, offerings: string[], n: number, kinds: Set<string> = new Set(['places', 'web', 'news']), recent: string[] = [], playbook: string[] = []) {
  const seenFirst = new Set(recent.map((q) => q.toLowerCase()));
  // A vertical agent's own search templates come first: they are what its playbook was written for.
  if (playbook.length && kinds.has('places')) {
    const own = playbook.filter((q) => !seenFirst.has(q.toLowerCase()));
    if (own.length >= n) return { queries: own.slice(0, n).map((query) => ({ query, kind: 'places' as const, rationale: `[MOCK playbook template] ${offerings[0] ?? ''}`.slice(0, 200) })) };
  }
  const places = campaign.cities.length ? campaign.cities : campaign.countries.length ? campaign.countries : [''];
  const industries = campaign.industries.length ? campaign.industries : ['business'];
  const templates = [
    (i: string, p: string) => ({ query: `${i} in ${p}`.trim(), kind: 'places' as const }),
    (i: string, p: string) => ({ query: `${i} ${p} launching app`, kind: 'web' as const }),
    (i: string, p: string) => ({ query: `${i} ${p} hiring app developer`, kind: 'web' as const }),
    (i: string, p: string) => ({ query: `${i} expansion ${p} news`, kind: 'news' as const }),
  ].filter((t) => kinds.has(t('', '').kind));
  const all = templates.flatMap((t) => industries.flatMap((i) => places.map((p) => t(i, p))));
  const seen = new Set(recent.map((q) => q.toLowerCase()));
  const fresh = all.filter((q) => !seen.has(q.query.toLowerCase()));
  const pick = (fresh.length ? fresh : all).slice(0, n);
  return { queries: pick.map((q) => ({ ...q, rationale: `[MOCK template] ${offerings[0] ?? ''}`.slice(0, 200) })) };
}

function mockClassify(results: DiscoveryResult[]): z.infer<typeof classificationSchema> {
  return {
    items: results.map((r, index) => {
      const text = `${r.title} ${r.snippet}`;
      const listy = /top \d+|best .* in|directory|wikipedia|list of/i.test(text);
      const high = /(hiring|looking for).{0,40}(developer|partner)|launching .{0,30}app|technology partner/i.test(text);
      const medium = EXPANSION_WORDING.test(text) || /zomato|swiggy|call us to book|whatsapp/i.test(text);
      return {
        index,
        isProspect: !listy,
        isCompetitor: false, // the word list in the rules decides without AI
        companyName: r.companyName ?? r.title.split(/[|–-]/)[0]!.trim(),
        industry: null,
        city: r.city ?? null,
        country: r.country ?? null,
        intent: listy ? 'none' : high ? 'high' : medium ? 'medium' : 'low',
        signal: `[MOCK keyword screen] ${r.snippet.slice(0, 160)}`,
        reason: '[MOCK] keyword heuristics, not AI',
      };
    }),
  };
}

function evidenceKind(r: DiscoveryResult, q: DiscoveryQuery): EvidenceKind {
  const host = r.url ? registrableDomain(r.url) : null;
  if (host && /linkedin\.com|x\.com|twitter\.com|facebook\.com|instagram\.com/.test(host)) return 'SOCIAL_POST';
  if (/hiring|career|job/i.test(`${r.title} ${r.url}`)) return 'JOB_LISTING';
  if (q.kind === 'news') return 'NEWS';
  if (r.source === 'GOOGLE_PLACES') return 'DIRECTORY_LISTING';
  return 'BUYING_INTENT';
}

export interface DiscoveryDeps {
  prisma: PrismaClient;
  ai: AiService;
  gate: SearchGate;
  providers: DiscoveryProvider[];
  /** Official Instagram API: enriches results whose website is an Instagram profile. */
  instagram?: InstagramClient | null;
  log: Logger;
  /** Called for each new lead so research starts. */
  enqueueResearch: (job: { companyId: string; leadId: string; campaignId: string }) => Promise<void>;
}

/**
 * Discovery agent for one campaign run:
 * plan queries (cheap model) → search (quota-gated) → rule filter (no AI) →
 * classify intent (one cheap batched call) → create company/lead/evidence → enqueue research.
 */
export async function runDiscovery(deps: DiscoveryDeps, campaignId: string, agentRunId: string) {
  const { prisma, ai, log } = deps;
  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId }, include: { offerings: { include: { offering: true } }, agent: true } });
  if (campaign.status !== 'ACTIVE') return { skipped: `campaign is ${campaign.status}` };
  const agent = campaign.agent;
  if (!agentEnabledFor(agent, isInternational(campaign.countries[0]))) return { skipped: `${agent!.name} is switched off for this desk (Agents)` };
  const us = await ai.settings.get('company.profile');
  const buyers = (xs: string[]) => withoutCompetitorSearches(xs, (x) => x, us.competitors);
  const industries = buyers(campaign.industries.length ? campaign.industries : (agent?.industries ?? []));

  const startOfDay = new Date(new Date().setUTCHours(0, 0, 0, 0));
  const createdToday = await prisma.lead.count({ where: { campaignId, createdAt: { gte: startOfDay } } });
  const remaining = campaign.dailyResearchLimit - createdToday;
  if (remaining <= 0) return { skipped: 'daily research limit reached', createdToday };

  // Settings → Markets: a switched-off country gets no discovery; each country has a daily lead cap.
  const markets = await ai.settings.get('markets.config');
  const primary = marketSwitchFor(markets, campaign.countries[0]);
  if (!primary.enabled) return { skipped: `${primary.name} is switched off in Settings → Markets` };
  const marketToday = new Map<string, number>();
  const leadsToday = async (code: string) => {
    if (!marketToday.has(code)) {
      const spellings = countrySpellings(code);
      const country = code === HOME_COUNTRY ? { OR: [{ country: null }, { country: { in: spellings } }] } : { country: { in: spellings } };
      marketToday.set(code, await prisma.lead.count({ where: { createdAt: { gte: startOfDay }, company: country } }));
    }
    return marketToday.get(code)!;
  };
  if ((await leadsToday(primary.code)) >= primary.dailyNewLeads) return { skipped: `daily lead limit for ${primary.name} reached (Settings → Markets)` };

  const cfg = await ai.settings.get('discovery.config');
  const wanted = new Set(campaign.discoverySources);
  const usable = deps.providers.filter(
    (p) => wanted.size === 0 || wanted.has(p.id) || (p.id === 'BRAVE_SEARCH' && (wanted.has('NEWS') || wanted.has('JOB_LISTING') || wanted.has('SOCIAL_PUBLIC'))),
  );
  if (!usable.length) return { skipped: 'no discovery provider configured for this campaign (add API keys or enable DISCOVERY_MOCK)' };
  const kinds = new Set(usable.flatMap((p) => p.kinds));

  const ownHosts = companyHosts(us);

  // 1. Plan queries: the cities that waited longest, avoiding searches already made.
  const recentRuns = await prisma.agentRun.findMany({
    where: { agent: 'DISCOVERY', campaignId, status: 'SUCCEEDED' },
    orderBy: { createdAt: 'desc' },
    take: 400,
    select: { output: true },
  });
  const past = recentRuns.map((r) => r.output as { queries?: string[]; cities?: string[] } | null).filter((x) => x?.queries?.length);
  const cities = nextCities(campaign.cities, past.map((p) => [...p!.queries!, ...(p!.cities ?? [])].join('; ')), cfg.queriesPerRun, campaignId);
  const recentQueries = past.flatMap((p) => p!.queries!).filter((q) => !cities.length || cities.some((c) => q.toLowerCase().includes(c.toLowerCase())));
  const templates = agent ? buyers(playbookQueries(agent.searchQueries, (cities.length ? cities : [null]).map((city) => ({ city, country: campaign.countries[0] ?? null })))) : [];
  const offerings = campaign.offerings.map((o) => `${o.offering.name}: ${o.offering.summary} Signals: ${o.offering.idealCustomerHints.join('; ')}`);

  const planned = await ai.structured({
    route: 'background',
    operation: 'discovery.queries',
    instructions: QUERY_INSTRUCTIONS,
    input: [
      `Offerings to sell:\n${offerings.join('\n') || 'anything we sell'}`,
      agent ? `${playbookBrief(agent, ['target', 'signals'])}\nExample searches from the playbook (reuse or vary them): ${templates.slice(0, 12).join('; ')}` : '',
      `Industries: ${industries.join(', ') || 'any'}`,
      `Countries: ${campaign.countries.join(', ') || 'any'}; Cities for this run (search only these, one query each): ${cities.join(', ') || 'any'}`,
      `Allowed query kinds: ${[...kinds].join(', ')}`,
      `Write ${cfg.queriesPerRun} queries. Recent queries to avoid:\n${recentQueries.slice(0, 20).join('\n') || '(none)'}`,
    ].filter(Boolean).join('\n\n'),
    schema: queriesSchema,
    schemaName: 'discovery_queries',
    maxOutputTokens: 800,
    context: { agentRunId, campaignId },
    mock: () => mockQueries({ ...campaign, cities, industries }, offerings, cfg.queriesPerRun, kinds, recentQueries, templates),
  });
  const queries = withoutCompetitorSearches(planned.data.queries, (q) => q.query, us.competitors).filter((q) => kinds.has(q.kind)).slice(0, cfg.queriesPerRun);

  // 2. Search.
  const cc = countryCode(campaign.countries[0]);
  const raw: { r: DiscoveryResult; q: DiscoveryQuery; rank: number }[] = [];
  const errors: string[] = [];
  for (const [i, q] of queries.entries()) {
    // Several providers can answer the same kind (web search and Instagram): take turns.
    const options = usable.filter((p) => p.kinds.includes(q.kind));
    const provider = options[i % options.length]!;
    const dq: DiscoveryQuery = { query: q.query, kind: q.kind, countryCode: cc, count: cfg.resultsPerQuery };
    try {
      (await deps.gate.search(provider, dq, { agentRunId, campaignId })).forEach((r, rank) => raw.push({ r, q: dq, rank }));
    } catch (err) {
      errors.push(`${q.query}: ${(err as Error).message}`);
      if (err instanceof QuotaExceededError) break;
    }
  }

  // The best of every city first, so one city cannot use up the day's leads.
  raw.sort((a, b) => a.rank - b.rank);

  // 2b. Many small businesses list only their Instagram page: read it through the official API
  // (bio, followers, and the real website when the bio has one).
  if (deps.instagram) {
    let looked = 0;
    for (const item of raw) {
      if (item.r.source === 'INSTAGRAM' || looked >= 10) continue;
      const username = instagramUsername(item.r.website) ?? instagramUsername(item.r.url);
      if (!username) continue;
      looked++;
      try {
        const p = await deps.instagram.lookup(username);
        if (!p) continue;
        item.r = { ...item.r, website: p.website ?? item.r.website, snippet: `${item.r.snippet}\nInstagram @${p.username}: ${profileSnippet(p)}`.slice(0, 2_000), companyName: item.r.companyName ?? p.name ?? undefined };
      } catch (err) {
        errors.push(`instagram @${username}: ${(err as Error).message}`);
        break;
      }
    }
  }

  // 3. Rule filter (no AI): duplicates, blocked/suppressed domains, companies already in this campaign.
  const suppressed = new Set(
    (await prisma.suppression.findMany({ where: { kind: 'DOMAIN' }, select: { value: true } })).map((s) => s.value),
  );
  const seen = new Set<string>();
  const candidates: { r: DiscoveryResult; q: DiscoveryQuery; domain: string | null }[] = [];
  let filtered = 0;
  let competitors = 0;
  for (const item of raw) {
    const site = item.r.website ?? item.r.url;
    let domain = registrableDomain(site);
    if (isNonCompanyDomain(domain, [...cfg.blockedDomains, ...ownHosts])) domain = null; // evidence page, not the company's site
    const key = domain ?? item.r.url ?? item.r.title;
    if (seen.has(key) || (domain && suppressed.has(domain))) {
      filtered++;
      continue;
    }
    seen.add(key);
    if (excludedBusiness(item.r.companyName, domain, cfg.excludedBusinesses)) {
      filtered++;
      continue;
    }
    // The name, and the business type Google gives a listing (the first part of its line).
    if (competitorType(item.r.companyName, us.competitors) || (item.r.source === 'GOOGLE_PLACES' && competitorType(item.r.snippet.split(' · ')[0], us.competitors))) {
      competitors++;
      continue;
    }
    if (domain) {
      const existing = await prisma.company.findUnique({ where: { dedupeKey: companyDedupeKey({ domain, name: '' }) }, select: { leads: { where: { OR: [{ campaignId }, { stage: 'DISQUALIFIED' }] }, select: { id: true } } } });
      if (existing?.leads.length) {
        filtered++;
        continue;
      }
    }
    // A non-company page with no named business cannot become a lead.
    if (!domain && !item.r.companyName && !item.r.snippet) {
      filtered++;
      continue;
    }
    candidates.push({ ...item, domain });
  }
  const batch = candidates.slice(0, cfg.maxCandidatesPerRun);

  // 4. Classify intent in one batched call.
  let classified: Classified[] = [];
  if (batch.length) {
    const res = await ai.structured({
      route: 'background',
      operation: 'discovery.classify',
      instructions: agent ? `${CLASSIFY_INSTRUCTIONS}\nJudge fit against this playbook; a business matching "Not a fit" is isProspect=false.\n${playbookBrief(agent, ['target', 'signals'])}` : CLASSIFY_INSTRUCTIONS,
      input: batch
        .map((c, i) =>
          wrapUntrusted(`[${i}] ${c.r.title}\n${c.r.snippet}\nURL: ${c.r.url ?? ''}\nWebsite: ${c.r.website ?? ''}`, { source: c.r.source, maxChars: 1_200 }),
        )
        .join('\n'),
      schema: classificationSchema,
      schemaName: 'discovery_classification',
      maxOutputTokens: 200 + batch.length * 120,
      context: { agentRunId, campaignId },
      mock: () => mockClassify(batch.map((b) => b.r)),
    });
    classified = res.data.items;
  }

  // 5. Create leads for real prospects above the intent threshold.
  let created = 0;
  let rejected = 0;
  let skippedByMarket = 0;
  for (const c of classified) {
    const cand = batch[c.index];
    if (!cand) continue;
    if (excludedBusiness(c.companyName, cand.domain, cfg.excludedBusinesses)) {
      rejected++;
      continue;
    }
    if (c.isCompetitor || competitorType(c.companyName, us.competitors)) {
      competitors++;
      continue;
    }
    if (!c.isProspect || INTENT_RANK[c.intent] < INTENT_RANK[cfg.minIntent] || !(c.companyName || cand.r.companyName)) {
      rejected++;
      continue;
    }
    if (created >= remaining) break;
    const country = c.country ?? cand.r.country ?? campaign.countries[0] ?? null;
    const sw = marketSwitchFor(markets, country);
    if (!sw.enabled || (await leadsToday(sw.code)) >= sw.dailyNewLeads) {
      skippedByMarket++;
      continue;
    }
    const website = cand.domain ? (cand.r.website ?? (cand.r.url ? new URL(cand.r.url).origin : null)) : null;
    const res = await upsertCompanyAndLead(
      prisma,
      {
        name: (cand.r.companyName ?? c.companyName)!,
        website,
        industry: c.industry,
        country,
        city: c.city ?? cand.r.city ?? null,
        address: cand.r.address ?? null,
        phone: cand.r.phone ?? null,
      },
      { campaignId, source: cand.r.source === 'GOOGLE_PLACES' ? 'GOOGLE_PLACES' : cand.r.source === 'INSTAGRAM' ? 'INSTAGRAM' : 'BRAVE_SEARCH', sourceUrl: cand.r.url, qualificationReason: `${c.intent} intent: ${c.signal}` },
      [{ kind: evidenceKind(cand.r, cand.q), title: cand.r.title, snippet: `${cand.r.snippet}\n\nScreening: ${c.signal}`, sourceUrl: cand.r.url, confidence: (INTENT_RANK[c.intent] + 1) / 4 }],
    );
    if (res.leadCreated) {
      created++;
      marketToday.set(sw.code, (marketToday.get(sw.code) ?? 0) + 1);
      await deps.enqueueResearch({ companyId: res.companyId, leadId: res.leadId, campaignId });
    }
  }

  const summary = {
    queries: queries.map((q) => q.query),
    cities,
    results: raw.length,
    filteredByRules: filtered,
    competitorsSkipped: competitors,
    classified: classified.length,
    rejectedByScreening: rejected,
    skippedByMarket,
    leadsCreated: created,
    errors,
    isMock: planned.isMock || usable.some((p) => p.isMock),
  };
  log.info({ campaignId, ...summary }, 'discovery run finished');
  return summary;
}
