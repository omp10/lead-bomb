import { z } from 'zod';
import { templateVariableSchema, WHATSAPP_PROVIDERS, type WhatsAppProvider, whatsappConfigSchema } from './whatsapp';
import { EXCLUDED_CHAINS } from './competitors';
import { EVENTS_DEFAULT, eventsConfigSchema } from './team';
import { CAPTURE_DEFAULT, captureConfigSchema } from './capture';
import { COMPANY_DEFAULT, companyProfileSchema } from './company';
import { DESKS_DEFAULT, desksConfigSchema } from './desks';
import { TESTS_DEFAULT, testsConfigSchema } from './ab-tests';
import { ALERTS_DEFAULT, alertsConfigSchema, SIGNALS_DEFAULT, signalsConfigSchema } from './signals';
import { ENQUIRIES_DEFAULT, enquiriesConfigSchema } from './enquiries';
import { DEFAULT_MEETINGS_CONFIG, meetingsConfigSchema } from './meetings';
import { DEFAULT_SCORING_CONFIG, scoringConfigSchema, validateScoringConfig } from './scoring';

/**
 * Runtime settings stored in the `SystemSetting` table (key → JSON value) and editable
 * from the admin panel. Each key has a schema and a default; the seed writes the defaults.
 */

export const modelRoutingSchema = z.object({
  background: z.string().min(1),
  standard: z.string().min(1),
  complex: z.string().min(1),
  embedding: z.string().min(1),
  embeddingDimensions: z.number().int().positive(),
});

/** USD per 1M tokens, from OpenAI's pricing page (checked 2026-12-12). Editable when prices change. */
export const modelPricingSchema = z.record(
  z.string(),
  z.object({ input: z.number().min(0), cachedInput: z.number().min(0), output: z.number().min(0) }),
);

export const budgetSchema = z.object({
  dailyLimitUsd: z.number().min(0),
  monthlyLimitUsd: z.number().min(0),
  /** Fraction of a limit at which an alert is raised. */
  alertAt: z.number().min(0).max(1),
});

export const agentControlSchema = z.object({
  /** Global emergency stop: no agent job does any work while true. */
  emergencyStop: z.boolean(),
  pausedAgents: z.array(z.string()),
});

export const agentLimitsSchema = z.object({
  maxAgentIterations: z.number().int().positive(),
  maxToolCallsPerRun: z.number().int().positive(),
  maxPagesPerSite: z.number().int().positive(),
  maxTokensPerRun: z.number().int().positive(),
  navigationTimeoutMs: z.number().int().positive(),
  auditCacheDays: z.number().int().positive(),
  researchCacheDays: z.number().int().positive(),
});

export const outreachPolicySchema = z.object({
  /** The "Send first emails automatically" switch of each panel. Off: a person approves every first email. */
  autoSendFirstEmails: z.object({ india: z.boolean(), international: z.boolean() }).default({ india: false, international: false }),
  maxEmailsPerDay: z.number().int().min(0),
  maxFollowUps: z.number().int().min(0),
  minDaysBetweenFollowUps: z.number().int().positive(),
  /** Phrases that immediately stop all contact with a prospect. */
  optOutPhrases: z.array(z.string()),
  // Fields below were added in stage 6; defaults keep older stored values valid.
  /** Display name on outgoing email, e.g. "Priya from Appzeto". */
  senderName: z.string().min(1).max(80).default('Appzeto Team'),
  /** Legal sender identity and postal address shown in every email footer (CAN-SPAM / good practice). */
  companyLegalName: z.string().min(1).default('BudgetAddaa E-Commerce Services Pvt Ltd (Appzeto)'),
  companyAddress: z.string().default('Indore, Madhya Pradesh, India'),
  /** Shown in every AI-written message. */
  aiDisclosure: z.string().min(10).default("This message was written with the help of Appzeto's AI assistant. Reply any time to reach a person."),
  /** Outbound messages (not replies) are only sent inside this window, in the prospect-agnostic sender time zone. */
  sendWindow: z
    .object({ timezone: z.string(), days: z.array(z.number().int().min(1).max(7)), startHour: z.number().int().min(0).max(23), endHour: z.number().int().min(1).max(24) })
    .default({ timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5], startHour: 10, endHour: 18 }),
  /** Loop guard: most AI replies in one conversation per day before a human is asked to step in. */
  maxAiRepliesPerConversationPerDay: z.number().int().min(1).max(50).default(6),
  /** Approved WhatsApp template for opening a chat with a consenting contact outside the 24-hour window. */
  whatsappTemplate: z.object({ name: z.string().min(1), language: z.string().min(1), variables: z.array(templateVariableSchema).max(10).default(['first_name']) }).nullable().default(null),
  /** Auto-send AI replies to inbound messages (false = every reply needs approval). */
  autoSendReplies: z.boolean().default(true),
});

/** Per-country master switch: a market that is off gets no discovery and no cold email. */
export const marketSwitchSchema = z.object({
  enabled: z.boolean(),
  /** New leads per day from discovery in this country (all campaigns together). */
  dailyNewLeads: z.number().int().min(0).max(1000),
  /** First emails per day to this country (all campaigns together). Replies are never capped. */
  dailyFirstEmails: z.number().int().min(0).max(500),
});
export const marketsConfigSchema = z.object({ markets: z.record(z.string().regex(/^[A-Z]{2}$/), marketSwitchSchema) });
export type MarketSwitch = z.infer<typeof marketSwitchSchema>;
export const DEFAULT_MARKET_SWITCH: MarketSwitch = { enabled: false, dailyNewLeads: 20, dailyFirstEmails: 10 };

export const discoveryConfigSchema = z.object({
  queriesPerRun: z.number().int().min(1).max(20),
  resultsPerQuery: z.number().int().min(1).max(20),
  /** Candidates sent to the intent classifier per run (cost control). */
  maxCandidatesPerRun: z.number().int().min(1).max(100),
  /** Minimum classified intent for a candidate to become a lead. */
  minIntent: z.enum(['none', 'low', 'medium', 'high']),
  /** Extra domains never treated as a company website. */
  blockedDomains: z.array(z.string()),
  /** Names or domains that are never leads, such as national chains run from head office. */
  excludedBusinesses: z.array(z.string().trim().min(2).max(80)).max(500).default([]),
  /** Re-research a company only after this many days. */
  researchCacheDays: z.number().int().positive(),
});

/**
 * Third-party search quotas and prices. Quotas are hard monthly caps enforced before each call.
 * Prices are USD per 1,000 calls — check each provider's pricing page and update here.
 */
export const discoveryQuotasSchema = z.object({
  braveMonthlyQueries: z.number().int().min(0),
  braveUsdPer1000: z.number().min(0),
  placesMonthlyCalls: z.number().int().min(0),
  placesUsdPer1000: z.number().min(0),
  /** Google's free searches a month for this kind of search; only those beyond it cost money. Lower it if the Google account is used elsewhere too. */
  placesFreeMonthlyCalls: z.number().int().nonnegative().default(1_000),
  hunterMonthlySearches: z.number().int().min(0),
  hunterUsdPer1000: z.number().min(0),
});

export const auditConfigSchema = z.object({
  /** Queue an audit automatically when research finishes for a lead with a website. */
  autoAuditAfterResearch: z.boolean(),
  /** Internal links checked for 4xx/5xx (one request each). */
  maxLinksChecked: z.number().int().min(0).max(50),
  /** Pages audited per site (homepage + most relevant). */
  maxPages: z.number().int().min(1).max(5),
  /** Send screenshots to the model (vision) for UX observations. Costs more. */
  useVision: z.boolean(),
  /** Mobile run throttling (Chrome DevTools Protocol): CPU slowdown factor and network profile. */
  mobileCpuSlowdown: z.number().min(1).max(8),
  mobileNetwork: z.enum(['none', 'fast4g', 'slow4g']),
  screenshotMaxHeight: z.number().int().min(800).max(12000),
});

export const qualificationConfigSchema = z.object({
  /** Queue qualification when research/audit finishes. */
  autoQualify: z.boolean(),
  /** Minimum temperature for stage QUALIFIED (lower = UNQUALIFIED). */
  minTemperature: z.enum(['HOT', 'WARM', 'NORMAL', 'COLD']),
  /** Minimum product fit (0–100) of the best offering for stage QUALIFIED. */
  minFitScore: z.number().min(0).max(100),
  /** Offerings rated per lead (the model only sees these candidates). */
  maxCandidateOfferings: z.number().int().min(1).max(10),
  /** Temperatures that notify the sales team when a lead first reaches them. */
  notifyOn: z.array(z.enum(['HOT', 'WARM'])),
});

export const SETTINGS = {
  /** Events posted to n8n (Setup → Integrations). */
  'events.config': { schema: eventsConfigSchema, default: EVENTS_DEFAULT },
  /** The company this installation sells for (Setup → Company). */
  'company.profile': {
    schema: companyProfileSchema,
    default: COMPANY_DEFAULT,
  },
  /** Adds Appzeto's products and the six built-in sales agents when missing. Off for other companies. */
  'company.starterContent': {
    schema: z.boolean(),
    default: true as boolean,
  },
  'qualification.config': {
    schema: qualificationConfigSchema,
    default: {
      autoQualify: true,
      minTemperature: 'NORMAL' as const,
      minFitScore: 50,
      maxCandidateOfferings: 5,
      notifyOn: ['HOT'] as ('HOT' | 'WARM')[],
    },
  },
  'audit.config': {
    schema: auditConfigSchema,
    default: {
      autoAuditAfterResearch: true,
      maxLinksChecked: 15,
      maxPages: 3,
      useVision: true,
      mobileCpuSlowdown: 4,
      mobileNetwork: 'slow4g' as const,
      screenshotMaxHeight: 5000,
    },
  },
  'discovery.config': {
    schema: discoveryConfigSchema,
    default: {
      queriesPerRun: 4,
      resultsPerQuery: 10,
      maxCandidatesPerRun: 20,
      minIntent: 'low' as const,
      blockedDomains: [] as string[],
      excludedBusinesses: EXCLUDED_CHAINS,
      researchCacheDays: 30,
    },
  },
  'discovery.quotas': {
    schema: discoveryQuotasSchema,
    default: {
      braveMonthlyQueries: 900,
      braveUsdPer1000: 5,
      placesMonthlyCalls: 300,
      placesUsdPer1000: 35,
      placesFreeMonthlyCalls: 1_000,
      hunterMonthlySearches: 25,
      hunterUsdPer1000: 0,
    },
  },
  'ai.modelRouting': {
    schema: modelRoutingSchema,
    default: {
      background: 'gpt-6-luna',
      standard: 'gpt-6.1-terra',
      complex: 'gpt-6.2-sol',
      embedding: 'text-embedding-3-small',
      embeddingDimensions: 1536,
    },
  },
  'ai.modelPricing': {
    schema: modelPricingSchema,
    default: {
      'gpt-6-luna': { input: 0.1, cachedInput: 0.01, output: 0.5 },
      'gpt-6.1-terra': { input: 1, cachedInput: 0.05, output: 5 },
      'gpt-6.2-sol': { input: 2, cachedInput: 0.1, output: 10 },
      'gpt-6.3-astra': { input: 8, cachedInput: 0.4, output: 40 },
      'text-embedding-3-small': { input: 0.02, cachedInput: 0.02, output: 0 },
      // Anthropic list prices (Claude API reference, 2026-11-03). Cache writes (1.25x input) are charged as plain input.
      'anthropic:claude-haiku-5-5': { input: 0.1, cachedInput: 0.01, output: 0.5 },
      'anthropic:claude-sonnet-5-5': { input: 2, cachedInput: 0.1, output: 10 },
      'anthropic:claude-opus-5-5': { input: 4, cachedInput: 0.2, output: 20 },
      // Gemini: add "gemini:<model>" entries in Settings with prices from Google's pricing page before routing to it.
    },
  },
  'budget.global': {
    schema: budgetSchema,
    // ≈ ₹2,500/month at ₹88/USD
    default: { dailyLimitUsd: 1.5, monthlyLimitUsd: 28, alertAt: 0.8 },
  },
  'agents.control': {
    schema: agentControlSchema,
    default: { emergencyStop: false, pausedAgents: [] as string[] },
  },
  'agents.limits': {
    schema: agentLimitsSchema,
    default: {
      maxAgentIterations: 8,
      maxToolCallsPerRun: 12,
      maxPagesPerSite: 8,
      maxTokensPerRun: 60_000,
      navigationTimeoutMs: 20_000,
      auditCacheDays: 30,
      researchCacheDays: 30,
    },
  },
  'outreach.policy': {
    schema: outreachPolicySchema,
    // Parsed so fields with schema defaults are filled in.
    default: outreachPolicySchema.parse({
      autoSendFirstEmails: { india: false, international: false },
      maxEmailsPerDay: 30,
      maxFollowUps: 3,
      minDaysBetweenFollowUps: 4,
      optOutPhrases: ['unsubscribe', 'stop', 'remove me', 'not interested', "don't contact", 'do not contact'],
    }),
  },
  'meetings.config': {
    schema: meetingsConfigSchema,
    default: DEFAULT_MEETINGS_CONFIG,
  },
  'scoring.config': {
    schema: scoringConfigSchema,
    default: DEFAULT_SCORING_CONFIG,
  },
  /** Which WhatsApp provider carries messages. Meta and WATI support full AI conversations; AiSensy sends approved templates only. */
  'channels.whatsapp': {
    schema: z.object({ provider: z.enum(WHATSAPP_PROVIDERS) }),
    default: { provider: 'meta' } as { provider: WhatsAppProvider },
  },
  /** Limits and manners for WhatsApp campaigns and chats (WhatsApp page) */
  'whatsapp.config': { schema: whatsappConfigSchema, default: whatsappConfigSchema.parse({}) },
  /** Buying-signal phrases checked on every prospect message (English, Hinglish, Hindi). */
  'conversation.signals': {
    schema: signalsConfigSchema,
    default: SIGNALS_DEFAULT,
  },
  /** Who is told about ultra-hot leads and new enquiries on WhatsApp (in-app alerts always). */
  'alerts.config': {
    schema: alertsConfigSchema,
    default: ALERTS_DEFAULT,
  },
  /** Who owns new leads: the India desk and the International desk. */
  'desks.config': {
    schema: desksConfigSchema,
    default: DESKS_DEFAULT,
  },
  /** A/B tests for the send time of first emails and for demos. */
  'tests.config': {
    schema: testsConfigSchema,
    default: TESTS_DEFAULT,
  },
  /** Enquiry intake: IndiaMART, enquiry email senders and routing to sales agents. */
  'enquiries.config': {
    schema: enquiriesConfigSchema,
    default: ENQUIRIES_DEFAULT,
  },
  /** Chat button, QR code, enquiry and referral forms (Setup → Integrations) */
  'capture.config': { schema: captureConfigSchema, default: CAPTURE_DEFAULT },
  /** Only India is on until an admin switches a country on in Settings → Markets. */
  'markets.config': {
    schema: marketsConfigSchema,
    default: { markets: { IN: { enabled: true, dailyNewLeads: 100, dailyFirstEmails: 30 } } } as { markets: Record<string, MarketSwitch> },
  },
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTINGS)[K]['schema']>;

export function parseSetting<K extends SettingKey>(key: K, value: unknown): SettingValue<K> {
  const parsed = SETTINGS[key].schema.parse(value) as SettingValue<K>;
  // Cross-field rules the schema alone cannot express.
  if (key === 'scoring.config') validateScoringConfig(parsed as SettingValue<'scoring.config'>);
  return parsed;
}
