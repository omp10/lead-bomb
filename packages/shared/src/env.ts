import { z } from 'zod';

const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const optionalString = z.preprocess(emptyToUndefined, z.string().optional());

/** Variables every process needs. */
export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'ENCRYPTION_KEY must be 32 bytes, base64 encoded'),
  AI_MODE: z.enum(['mock', 'live']).default('mock'),
  OPENAI_API_KEY: optionalString,
  ANTHROPIC_API_KEY: optionalString,
  GEMINI_API_KEY: optionalString,
  /** Optional: record every AI request (JSONL) here so the model comparison can replay them. Contains prospect data. */
  AI_CAPTURE_DIR: optionalString,
  USD_INR_RATE: z.coerce.number().positive().default(88),
  /** Screenshots and reports (worker writes, API serves). Relative paths are resolved from the repo root. */
  STORAGE_DIR: z.string().default('./storage'),
  /** Public base URL of the API (unsubscribe links, OAuth callbacks, webhooks). */
  API_PUBLIC_URL: z.string().url().default('http://localhost:4000'),
  /** true = email/WhatsApp go to a labelled mock outbox even if credentials exist. */
  CHANNELS_MOCK: z.preprocess((v) => v === 'true' || v === '1', z.boolean()).default(false),
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,
  /** Mailbox for client emails when it is not Gmail (Hostinger by default). Used instead of Gmail once set. */
  MAILBOX_ADDRESS: z.preprocess(emptyToUndefined, z.email().optional()),
  MAILBOX_SMTP_HOST: z.preprocess(emptyToUndefined, z.string().default('smtp.hostinger.com')),
  MAILBOX_IMAP_HOST: z.preprocess(emptyToUndefined, z.string().default('imap.hostinger.com')),
  WHATSAPP_PHONE_NUMBER_ID: optionalString,
  WHATSAPP_ACCESS_TOKEN: optionalString,
  /** Graph API version, e.g. "v23.0". Required for WhatsApp: use the current one from Meta's changelog. */
  WHATSAPP_GRAPH_API_VERSION: z.preprocess(emptyToUndefined, z.string().regex(/^v\d+\.\d+$/).optional()),
  /** WhatsApp Business Account id: needed to list templates from Meta. */
  WHATSAPP_BUSINESS_ACCOUNT_ID: optionalString,
  /** WATI API access: the host from WATI (Developers), e.g. https://live-mt-server.wati.io, and its token. */
  WATI_API_URL: z.preprocess(emptyToUndefined, z.string().regex(/^https:\/\/([a-z0-9-]+\.)+wati\.io$/, 'must look like https://live-mt-server.wati.io').optional()),
  WATI_API_TOKEN: optionalString,
  /** Secret part of our WATI webhook address: /api/v1/webhooks/wati/<secret>. WATI does not sign webhooks. */
  WATI_WEBHOOK_SECRET: z.preprocess(emptyToUndefined, z.string().min(24).optional()),
  /** AiSensy API Campaign key (Developer → API Campaign key). Used when Settings → Integrations picks AiSensy. */
  AISENSY_API_KEY: optionalString,
  /** IndiaMART Lead Manager CRM key (Lead Manager → Import/Export Leads → Pull API). */
  INDIAMART_CRM_KEY: optionalString,
  /** Secret part of our IndiaMART Push API address: /api/v1/webhooks/indiamart/<secret>. */
  INDIAMART_PUSH_SECRET: optionalString,
  /** Bearer token for /api/v1/webhooks/enquiries (n8n, website forms, Zapier). */
  ENQUIRY_WEBHOOK_TOKEN: optionalString,
  /** Instagram Graph API (business discovery): a long-lived token and our Instagram business account id. */
  INSTAGRAM_ACCESS_TOKEN: optionalString,
  INSTAGRAM_BUSINESS_ID: optionalString,
  INSTAGRAM_GRAPH_API_VERSION: z.preprocess(emptyToUndefined, z.string().regex(/^v\d+\.\d+$/).optional()),
});

export const apiEnvSchema = baseEnvSchema.extend({
  API_PORT: z.coerce.number().int().positive().default(4000),
  DASHBOARD_URL: z.string().default('http://localhost:3000'),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(14),
  WHATSAPP_APP_SECRET: optionalString,
  WHATSAPP_VERIFY_TOKEN: optionalString,
});

export const workerEnvSchema = baseEnvSchema.extend({
  /** Base64, so any character is safe in .env. Set it with infrastructure/scripts/set-key.sh mailbox. */
  MAILBOX_PASSWORD_BASE64: optionalString,
  /** Prospect messages handled at the same time (each waits mostly on the AI). Raise for big campaigns. */
  CONVERSATION_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(12),
  BROWSER_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  /** Empty = Playwright's bundled Chromium (Docker/VPS). "chrome" or "msedge" = installed browser (useful on Windows). */
  BROWSER_CHANNEL: z.preprocess(emptyToUndefined, z.enum(['chrome', 'msedge']).optional()),
  /** Use the clearly labelled mock discovery provider even when real keys are set. */
  DISCOVERY_MOCK: z.preprocess((v) => v === 'true' || v === '1', z.boolean()).default(false),
  BRAVE_SEARCH_API_KEY: optionalString,
  GOOGLE_PLACES_API_KEY: optionalString,
  HUNTER_API_KEY: optionalString,
});

export type BaseEnv = z.infer<typeof baseEnvSchema>;
export type ApiEnv = z.infer<typeof apiEnvSchema>;
export type WorkerEnv = z.infer<typeof workerEnvSchema>;

/**
 * Parse process.env against a schema and fail fast with a readable message.
 * Secrets are never echoed: only variable names and problems are printed.
 */
export function loadEnv<S extends z.ZodType>(schema: S, source: NodeJS.ProcessEnv = process.env): z.infer<S> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  const env = result.data as z.infer<S> & BaseEnv;
  if (env.AI_MODE === 'live' && !env.OPENAI_API_KEY && !env.ANTHROPIC_API_KEY && !env.GEMINI_API_KEY) {
    throw new Error('Invalid environment configuration:\n  - AI_MODE=live needs at least one of OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY');
  }
  const unsafe = env.NODE_ENV === 'production' ? productionProblems(env) : [];
  if (unsafe.length) throw new Error(`Unsafe production configuration:\n${unsafe.map((p) => `  - ${p}`).join('\n')}`);
  return env;
}

/**
 * Settings that are fine on a laptop but dangerous on a server: example secrets copied from
 * .env.example, the development database password, or public URLs left on localhost.
 * Returns readable problems (never the values themselves).
 */
export function productionProblems(env: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const str = (k: string) => (typeof env[k] === 'string' ? (env[k] as string) : undefined);
  for (const k of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) {
    if (str(k)?.includes('change-me')) problems.push(`${k}: still the example value; generate a random secret`);
  }
  if (str('JWT_ACCESS_SECRET') && str('JWT_ACCESS_SECRET') === str('JWT_REFRESH_SECRET')) {
    problems.push('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different');
  }
  if (str('DATABASE_URL')?.includes('appzeto_dev_password')) problems.push('DATABASE_URL: uses the development database password');
  for (const k of ['API_PUBLIC_URL', 'DASHBOARD_URL']) {
    const v = str(k);
    if (v && /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(v)) problems.push(`${k}: points at localhost; set the public https address`);
  }
  return problems;
}
