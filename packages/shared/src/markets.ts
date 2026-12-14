/**
 * Markets: what changes when a lead is outside India. Local time zone and work week
 * (cold email only goes out in the prospect's business hours), currency for any
 * figures, the email rules the AI follows there, and whether personal mailboxes are
 * off-limits (GDPR-style markets: business addresses only).
 */

export const HOME_COUNTRY = 'IN';

export interface Market {
  code: string;
  name: string;
  flag: string;
  /** IANA zone used when the contact has none of its own. */
  timezone: string;
  /** ISO weekdays, 1 = Monday. */
  workDays: number[];
  currency: string;
  region: 'India' | 'Middle East' | 'Europe' | 'Americas' | 'Asia Pacific' | 'Africa';
  /** Only email business addresses (never free personal mailboxes). */
  businessEmailOnly: boolean;
  /** Extra rules for the AI writing to this market. */
  emailRules: string;
}

const GCC_RULES =
  'Gulf business etiquette: formal, polite and brief; use "Dear {Name}" or "Hello {Company} team". Never mention religion, politics or the royal family. Respect that the work week is Monday to Friday. UAE anti-spam rules: identify Appzeto clearly and keep the opt-out.';
const GDPR_RULES =
  'GDPR/PECR market: write only to business addresses; say in one sentence why you are contacting this business (a specific observation); keep it short; never imply an existing relationship. The opt-out link must be respected immediately.';
const US_RULES = 'CAN-SPAM market: honest subject line, no deceptive claims; the footer with postal address and opt-out is added automatically.';
const GENERIC_RULES = 'International prospect: plain, friendly international English; avoid India-specific references and idioms.';

const M = (code: string, name: string, flag: string, timezone: string, region: Market['region'], currency: string, rules: string, opts: { workDays?: number[]; businessEmailOnly?: boolean } = {}): Market => ({
  code,
  name,
  flag,
  timezone,
  region,
  currency,
  emailRules: rules,
  workDays: opts.workDays ?? [1, 2, 3, 4, 5],
  businessEmailOnly: opts.businessEmailOnly ?? false,
});

const SUN_THU = [7, 1, 2, 3, 4];

export const MARKETS: Record<string, Market> = Object.fromEntries(
  [
    M('IN', 'India', '🇮🇳', 'Asia/Kolkata', 'India', 'INR', '', { workDays: [1, 2, 3, 4, 5, 6] }),
    M('AE', 'United Arab Emirates', '🇦🇪', 'Asia/Dubai', 'Middle East', 'AED', GCC_RULES),
    M('SA', 'Saudi Arabia', '🇸🇦', 'Asia/Riyadh', 'Middle East', 'SAR', GCC_RULES, { workDays: SUN_THU }),
    M('QA', 'Qatar', '🇶🇦', 'Asia/Qatar', 'Middle East', 'QAR', GCC_RULES, { workDays: SUN_THU }),
    M('OM', 'Oman', '🇴🇲', 'Asia/Muscat', 'Middle East', 'OMR', GCC_RULES, { workDays: SUN_THU }),
    M('KW', 'Kuwait', '🇰🇼', 'Asia/Kuwait', 'Middle East', 'KWD', GCC_RULES, { workDays: SUN_THU }),
    M('BH', 'Bahrain', '🇧🇭', 'Asia/Bahrain', 'Middle East', 'BHD', GCC_RULES, { workDays: SUN_THU }),
    M('GB', 'United Kingdom', '🇬🇧', 'Europe/London', 'Europe', 'GBP', GDPR_RULES, { businessEmailOnly: true }),
    M('IE', 'Ireland', '🇮🇪', 'Europe/Dublin', 'Europe', 'EUR', GDPR_RULES, { businessEmailOnly: true }),
    M('DE', 'Germany', '🇩🇪', 'Europe/Berlin', 'Europe', 'EUR', GDPR_RULES, { businessEmailOnly: true }),
    M('FR', 'France', '🇫🇷', 'Europe/Paris', 'Europe', 'EUR', GDPR_RULES, { businessEmailOnly: true }),
    M('NL', 'Netherlands', '🇳🇱', 'Europe/Amsterdam', 'Europe', 'EUR', GDPR_RULES, { businessEmailOnly: true }),
    M('US', 'United States', '🇺🇸', 'America/New_York', 'Americas', 'USD', US_RULES),
    M('CA', 'Canada', '🇨🇦', 'America/Toronto', 'Americas', 'CAD', 'Canada (CASL): business addresses published by the business only; identify Appzeto and keep the opt-out.', { businessEmailOnly: true }),
    M('AU', 'Australia', '🇦🇺', 'Australia/Sydney', 'Asia Pacific', 'AUD', 'Australia (Spam Act): business addresses published by the business only; identify Appzeto and keep the opt-out.', { businessEmailOnly: true }),
    M('NZ', 'New Zealand', '🇳🇿', 'Pacific/Auckland', 'Asia Pacific', 'NZD', GENERIC_RULES, { businessEmailOnly: true }),
    M('SG', 'Singapore', '🇸🇬', 'Asia/Singapore', 'Asia Pacific', 'SGD', GENERIC_RULES),
    M('MY', 'Malaysia', '🇲🇾', 'Asia/Kuala_Lumpur', 'Asia Pacific', 'MYR', GENERIC_RULES),
    M('ID', 'Indonesia', '🇮🇩', 'Asia/Jakarta', 'Asia Pacific', 'IDR', GENERIC_RULES),
    M('PH', 'Philippines', '🇵🇭', 'Asia/Manila', 'Asia Pacific', 'PHP', GENERIC_RULES),
    M('NP', 'Nepal', '🇳🇵', 'Asia/Kathmandu', 'Asia Pacific', 'NPR', GENERIC_RULES, { workDays: [7, 1, 2, 3, 4, 5] }),
    M('BD', 'Bangladesh', '🇧🇩', 'Asia/Dhaka', 'Asia Pacific', 'BDT', GENERIC_RULES, { workDays: SUN_THU }),
    M('LK', 'Sri Lanka', '🇱🇰', 'Asia/Colombo', 'Asia Pacific', 'LKR', GENERIC_RULES),
    M('NG', 'Nigeria', '🇳🇬', 'Africa/Lagos', 'Africa', 'NGN', GENERIC_RULES),
    M('KE', 'Kenya', '🇰🇪', 'Africa/Nairobi', 'Africa', 'KES', GENERIC_RULES),
    M('ZA', 'South Africa', '🇿🇦', 'Africa/Johannesburg', 'Africa', 'ZAR', 'South Africa (POPIA): business addresses only; identify Appzeto and keep the opt-out.', { businessEmailOnly: true }),
    M('EG', 'Egypt', '🇪🇬', 'Africa/Cairo', 'Africa', 'EGP', GENERIC_RULES, { workDays: SUN_THU }),
  ].map((m) => [m.code, m]),
);

const ALIASES: Record<string, string> = {
  'united states of america': 'US', usa: 'US', us: 'US', america: 'US', uk: 'GB', 'great britain': 'GB', england: 'GB', scotland: 'GB', wales: 'GB',
  uae: 'AE', emirates: 'AE', dubai: 'AE', 'abu dhabi': 'AE', sharjah: 'AE', ksa: 'SA', 'kingdom of saudi arabia': 'SA',
};

/** ISO code for a country name, alias or code; undefined when unknown. */
export function marketCode(country?: string | null): string | undefined {
  if (!country) return undefined;
  const c = country.trim();
  if (/^[A-Za-z]{2}$/.test(c)) return c.toUpperCase();
  const k = c.toLowerCase();
  return ALIASES[k] ?? Object.values(MARKETS).find((m) => m.name.toLowerCase() === k)?.code;
}

/** The market for a stored country (name or code); null when unknown or empty. */
export function marketFor(country?: string | null): Market | null {
  const code = marketCode(country);
  return code ? (MARKETS[code] ?? null) : null;
}

/** True for any known country other than India (unknown countries count as home). */
export function isInternational(country?: string | null): boolean {
  const code = marketCode(country);
  return Boolean(code && code !== HOME_COUNTRY);
}

/** Every stored spelling of the home country, for database filters. */
export const HOME_COUNTRY_NAMES = ['India', 'IN', 'india', 'in'];

/**
 * Send window for unsolicited email to a lead: the policy's hours, in the prospect's own
 * time zone and work week when the lead is abroad; the policy unchanged at home.
 */
export function sendWindowFor<W extends { timezone: string; days: number[]; startHour: number; endHour: number }>(policy: W, country?: string | null, contactTimezone?: string | null): W {
  const m = marketFor(country);
  if (!m || m.code === HOME_COUNTRY) return policy;
  return { ...policy, timezone: validTimeZone(contactTimezone) ?? m.timezone, days: m.workDays };
}

function validTimeZone(tz?: string | null): string | null {
  if (!tz) return null;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

const FREE_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'yahoo.co.in', 'hotmail.com', 'hotmail.co.uk', 'outlook.com', 'live.com', 'msn.com',
  'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.de', 'web.de', 'mail.com', 'yandex.com', 'zoho.com', 'rediffmail.com',
]);

/** Free personal mailbox (gmail.com, outlook.com, ...), not a business domain. */
export function isFreeMailbox(email?: string | null): boolean {
  const domain = email?.split('@')[1]?.trim().toLowerCase();
  return Boolean(domain && FREE_MAIL.has(domain));
}

/** Prompt lines for the AI when the prospect is abroad; empty at home. */
export function marketGuidance(country?: string | null): string {
  const m = marketFor(country);
  if (!m || m.code === HOME_COUNTRY) return '';
  return [
    `Prospect market: ${m.name} (${m.region}). Appzeto is a software company based in India that serves clients worldwide: say so plainly if relevant, never hide it.`,
    `Write in clear international English. No India-specific references, idioms or rupee amounts; if a figure is ever approved for use, give it in ${m.currency} or USD.`,
    m.emailRules,
  ].join('\n');
}

/** Every way a country may be stored (name, code, aliases), for exact-match database filters. */
export function countrySpellings(code: string): string[] {
  const m = MARKETS[code.toUpperCase()];
  if (!m) return [code];
  const aliases = Object.entries(ALIASES).filter(([, c]) => c === m.code).map(([a]) => a);
  return [...new Set([m.name, m.code, ...aliases].flatMap((s) => [s, s.toLowerCase(), s.toUpperCase()]))];
}

/** Funnel buckets shown per country on the International page. */
export const FUNNEL_STAGES = {
  qualified: ['QUALIFIED'],
  contacted: ['CONTACTED', 'NURTURING'],
  replied: ['ENGAGED'],
  meetings: ['MEETING_BOOKED'],
  won: ['CONVERTED'],
} as const;
