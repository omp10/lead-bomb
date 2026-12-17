import { type AiService, type ImageInput, UNTRUSTED_CONTENT_POLICY, wrapUntrusted } from '@appzeto/ai';
import { z } from 'zod';
import type { Category, MeasuredFinding, Severity } from './checks';

export const interpretationSchema = z.object({
  /** 3–5 plain sentences for a sales executive. */
  summary: z.string(),
  /** Keys of the measured findings that matter most commercially, most important first (max 5). */
  topFindingKeys: z.array(z.string()),
  /** Offering per measured finding (slug from the list, or null). */
  offeringByFinding: z.array(z.object({ key: z.string(), offeringSlug: z.string().nullable() })),
  /** UX/design/content observations from the screenshots or text. Stored as INFERRED. */
  observations: z.array(
    z.object({
      title: z.string(),
      category: z.enum(['UX_DESIGN', 'CONVERSION', 'CONTENT', 'BOOKING_ORDERING', 'ECOMMERCE', 'INDUSTRY_FEATURE', 'MOBILE']),
      severity: z.enum(['INFO', 'LOW', 'MEDIUM']),
      evidence: z.string(),
      businessImpact: z.string(),
      recommendation: z.string(),
      offeringSlug: z.string().nullable(),
      confidence: z.number().min(0).max(1),
    }),
  ),
  /** One short, respectful talking point for outreach. No prices, no guarantees. */
  salesAngle: z.string(),
});
export type Interpretation = z.infer<typeof interpretationSchema>;

const INSTRUCTIONS = `You are a senior web consultant at {{company}} ({{about}}) preparing an audit summary for the sales team.
${UNTRUSTED_CONTENT_POLICY}
You receive findings that were MEASURED by tools (facts) and the site's text${''} (and possibly screenshots).
Rules:
- Never change, exaggerate or add numbers to measured findings. Never claim a security vulnerability: security items are passive header checks only.
- summary: 3–5 sentences, plain language, the business impact first. Mention lab results as lab results.
- topFindingKeys: up to 5 keys from the measured list, the ones most likely to matter to this business commercially.
- offeringByFinding: for every measured finding key, the best {{company}} offering slug from the provided list, or null. Use only listed slugs.
- observations: at most 5 additional observations you can support from the screenshots or text (layout, clarity, trust signals, missing industry features such as online ordering, table booking, room availability, prescription upload). Phrase them as observations ("appears", "we could not find"), never as measured facts. Severity at most MEDIUM. Do not repeat measured findings.
- salesAngle: one or two sentences a salesperson could use to open a helpful conversation. No prices, discounts, timelines or guarantees.`;

/** Default offering for each measured finding; the AI may refine it in live mode. */
export function defaultOfferingSlug(f: { key: string; category: Category }, aggregatorLinks: string[], industry: string | null): string | null {
  if (f.key === 'tech.noapp') return 'mobile-apps';
  if (f.key === 'order.aggregators' || f.category === 'BOOKING_ORDERING') {
    const a = aggregatorLinks.join(' ') + ' ' + (industry ?? '');
    if (/zomato|swiggy|ubereats|doordash|talabat|restaurant|food|cafe/i.test(a)) return 'appzeto-food';
    if (/booking\.com|makemytrip|goibibo|agoda|airbnb|hotel|resort/i.test(a)) return 'appzeto-hotels';
    if (/pharmeasy|1mg|pharmacy|chemist/i.test(a)) return 'appzeto-pharmacy';
    if (/urbancompany|salon|repair|cleaning/i.test(a)) return 'appzeto-services';
    return 'websites';
  }
  const byCategory: Partial<Record<Category, string>> = {
    PERFORMANCE: 'websites',
    SEO: 'seo',
    ACCESSIBILITY: 'websites',
    MOBILE: 'websites',
    UX_DESIGN: 'websites',
    CONVERSION: 'websites',
    CONTACT: 'websites',
    SECURITY_BASICS: 'maintenance-support',
    CONTENT: 'maintenance-support',
    TECHNOLOGY: 'maintenance-support',
  };
  return byCategory[f.category] ?? null;
}

const RANK: Record<Severity, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, INFO: 0 };

function mockInterpretation(findings: MeasuredFinding[], ctx: InterpretContext): Interpretation {
  const top = [...findings].sort((a, b) => RANK[b.severity] - RANK[a.severity]).slice(0, 5);
  const counts = findings.reduce<Record<string, number>>((m, f) => ((m[f.severity] = (m[f.severity] ?? 0) + 1), m), {});
  return {
    summary: `[MOCK — no AI was used] Automated checks found ${findings.length} issue(s) on ${ctx.companyName}'s website (${Object.entries(counts).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(', ') || 'none'}). Most important: ${top.map((f) => f.title).join('; ') || 'nothing significant'}.`,
    topFindingKeys: top.map((f) => f.key),
    offeringByFinding: findings.map((f) => ({ key: f.key, offeringSlug: defaultOfferingSlug(f, ctx.aggregatorLinks, ctx.industry) })),
    observations: [],
    salesAngle: '[MOCK] Share the top two measured issues and offer a short call to walk through the full report.',
  };
}

export interface InterpretContext {
  companyName: string;
  industry: string | null;
  profileSummary: string | null;
  pageText: string;
  pageUrl: string;
  aggregatorLinks: string[];
  offerings: { slug: string; name: string; summary: string }[];
  screenshots: ImageInput[];
}

export async function interpretAudit(ai: AiService, findings: MeasuredFinding[], ctx: InterpretContext, runCtx: { agentRunId: string; leadId?: string; campaignId?: string }) {
  const measured = findings.map((f) => ({ key: f.key, title: f.title, category: f.category, severity: f.severity, evidence: f.evidence }));
  const input = [
    `Business: ${ctx.companyName}${ctx.industry ? ` (${ctx.industry})` : ''}`,
    ctx.profileSummary ? `Research summary (our own earlier analysis): ${ctx.profileSummary.slice(0, 800)}` : '',
    `Our offerings (use these slugs only):\n${ctx.offerings.map((o) => `- ${o.slug}: ${o.name} — ${o.summary.slice(0, 160)}`).join('\n')}`,
    `Measured findings (facts):\n${JSON.stringify(measured, null, 1)}`,
    'Home page text:',
    wrapUntrusted(ctx.pageText, { source: ctx.pageUrl, maxChars: 4_000 }),
    ctx.screenshots.length ? `Screenshots attached: ${ctx.screenshots.length === 2 ? 'desktop, then mobile' : 'home page'} (top of page).` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const res = await ai.structured({
    // The facts are measured by code; the small model only words them. This runs for every lead and was most of the AI bill.
    route: 'background',
    operation: 'audit.interpret',
    instructions: INSTRUCTIONS,
    input,
    images: ctx.screenshots,
    schema: interpretationSchema,
    schemaName: 'audit_interpretation',
    maxOutputTokens: 2_500,
    context: runCtx,
    mock: () => mockInterpretation(findings, ctx),
  });

  // Validate the model's references: unknown keys and slugs are dropped, not trusted.
  const keys = new Set(findings.map((f) => f.key));
  const slugs = new Set(ctx.offerings.map((o) => o.slug));
  const data = res.data;
  data.topFindingKeys = data.topFindingKeys.filter((k) => keys.has(k)).slice(0, 5);
  data.offeringByFinding = data.offeringByFinding.filter((m) => keys.has(m.key)).map((m) => ({ ...m, offeringSlug: m.offeringSlug && slugs.has(m.offeringSlug) ? m.offeringSlug : null }));
  data.observations = data.observations.slice(0, 5).map((o) => ({ ...o, offeringSlug: o.offeringSlug && slugs.has(o.offeringSlug) ? o.offeringSlug : null }));
  return { ...res, data };
}
