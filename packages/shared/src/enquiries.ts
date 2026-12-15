import { z } from 'zod';

/**
 * Inbound enquiries: buyers who contacted us (IndiaMART, Justdial, Sulekha, our site, n8n).
 * Pure helpers shared by the API and worker.
 */

export const ENQUIRY_SOURCES = ['INDIAMART', 'JUSTDIAL', 'SULEKHA', 'WEBSITE', 'WEBHOOK', 'EMAIL', 'MANUAL', 'WHATSAPP', 'REFERRAL', 'WEBCHAT'] as const;
export type EnquirySourceId = (typeof ENQUIRY_SOURCES)[number];

export const ENQUIRY_SOURCE_LABEL: Record<EnquirySourceId, string> = {
  INDIAMART: 'IndiaMART',
  JUSTDIAL: 'Justdial',
  SULEKHA: 'Sulekha',
  WEBSITE: 'Website form',
  WEBHOOK: 'n8n / webhook',
  EMAIL: 'Email',
  MANUAL: 'Added by hand',
  WHATSAPP: 'WhatsApp chat',
  REFERRAL: 'Referral',
  WEBCHAT: 'Website chat',
};

export interface EnquiryFields {
  externalId?: string | null;
  name?: string | null;
  company?: string | null;
  email?: string | null;
  phone?: string | null;
  altPhone?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  product?: string | null;
  message?: string | null;
  category?: string | null;
  receivedAt?: string | null;
  queryType?: string | null;
}

/** +E.164 for a phone written any common way; bare 10-digit Indian mobiles get +91. */
export function normalizePhone(raw?: string | null, defaultCountryCode = '91'): string | null {
  if (!raw) return null;
  let s = String(raw).trim().replace(/[^\d+]/g, '').replace(/^00/, '+');
  if (!s.startsWith('+')) {
    if (/^0?[6-9]\d{9}$/.test(s)) s = `+${defaultCountryCode}${s.replace(/^0/, '')}`;
    else if (new RegExp(`^${defaultCountryCode}[6-9]\\d{9}$`).test(s)) s = `+${s}`;
    else return null;
  }
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() || null : null);
const ISO_COUNTRY: Record<string, string> = { IN: 'India', AE: 'United Arab Emirates', US: 'United States', GB: 'United Kingdom', SA: 'Saudi Arabia', NP: 'Nepal', BD: 'Bangladesh' };

/** Reads one IndiaMART Lead Manager record (Pull or Push API); tolerant of missing fields and older/newer versions. */
export function parseIndiaMartLead(raw: Record<string, unknown>): EnquiryFields {
  const g = (...keys: string[]) => {
    for (const k of keys) {
      const v = str(raw[k]);
      if (v) return v;
    }
    return null;
  };
  const iso = g('SENDER_COUNTRY_ISO', 'COUNTRY_ISO');
  const subject = g('SUBJECT');
  return {
    externalId: g('UNIQUE_QUERY_ID', 'QUERY_ID', 'QID'),
    name: g('SENDER_NAME'),
    company: g('SENDER_COMPANY'),
    email: g('SENDER_EMAIL', 'SENDER_EMAIL_ALT'),
    phone: g('SENDER_MOBILE', 'SENDER_PHONE', 'SENDER_MOBILE_ALT'),
    altPhone: g('SENDER_MOBILE_ALT', 'SENDER_PHONE_ALT'),
    city: g('SENDER_CITY'),
    state: g('SENDER_STATE'),
    country: iso ? (ISO_COUNTRY[iso.toUpperCase()] ?? iso.toUpperCase()) : null,
    product: g('QUERY_PRODUCT_NAME') ?? subject,
    message: [g('QUERY_MESSAGE'), subject && subject !== g('QUERY_PRODUCT_NAME') ? subject : null].filter(Boolean).join('\n') || null,
    category: g('QUERY_MCAT_NAME'),
    receivedAt: g('QUERY_TIME'),
    queryType: g('QUERY_TYPE'),
  };
}

/** IndiaMART wants times like 14-Dec-202609:30:00 (IST). */
export function indiaMartTime(d: Date) {
  const ist = new Date(d.getTime() + 330 * 60_000);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][ist.getUTCMonth()];
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(ist.getUTCDate())}-${mon}-${ist.getUTCFullYear()}${p(ist.getUTCHours())}:${p(ist.getUTCMinutes())}:${p(ist.getUTCSeconds())}`;
}

/** Picks the agent whose keywords appear most in the enquiry; ties go to the earlier rule. */
export function routeEnquiry(text: string, rules: { agentKey: string; keywords: string[] }[], fallback: string | null): string | null {
  const t = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  let best: { key: string; hits: number } | null = null;
  for (const r of rules) {
    const hits = r.keywords.filter((k) => {
      const kw = k.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      return kw.length > 1 && t.includes(` ${kw} `);
    }).length;
    if (hits && (!best || hits > best.hits)) best = { key: r.agentKey, hits };
  }
  return best?.key ?? fallback;
}

export const enquiriesConfigSchema = z.object({
  indiamart: z.object({
    enabled: z.boolean(),
    /** Lead Manager Pull API address (configurable in case IndiaMART moves to a new version) */
    pullUrl: z.string().url(),
    /** IndiaMART allows one pull every 5 minutes at most */
    pollMinutes: z.number().int().min(5).max(1_440),
    /** How far back the first pull looks (IndiaMART allows up to 7 days) */
    lookbackHours: z.number().int().min(1).max(168),
  }),
  /** Enquiry emails from these domains become leads instead of "unknown sender" alerts */
  emailSenders: z.array(z.object({ domain: z.string().min(3).max(100), source: z.enum(ENQUIRY_SOURCES) })).max(30),
  /** Which agent takes an enquiry, by words in the product and message */
  routing: z.array(z.object({ agentKey: z.string().max(40), keywords: z.array(z.string().max(60)).max(80) })).max(20),
  fallbackAgentKey: z.string().max(40).nullable(),
});

export const ENQUIRIES_DEFAULT: z.infer<typeof enquiriesConfigSchema> = {
  indiamart: { enabled: true, pullUrl: 'https://mapi.indiamart.com/wservce/crm/crmListing/v2/', pollMinutes: 10, lookbackHours: 48 },
  emailSenders: [
    { domain: 'justdial.com', source: 'JUSTDIAL' },
    { domain: 'sulekha.com', source: 'SULEKHA' },
    { domain: 'indiamart.com', source: 'INDIAMART' },
  ],
  routing: [
    { agentKey: 'food', keywords: ['food', 'restaurant', 'cloud kitchen', 'kitchen', 'cafe', 'bakery', 'tiffin', 'meal', 'zomato', 'swiggy', 'food delivery', 'catering', 'sweet shop'] },
    { agentKey: 'quick_commerce', keywords: ['grocery', 'kirana', 'quick commerce', 'pharmacy', 'medicine', 'medical store', 'blinkit', 'zepto', 'instamart', 'dark store', 'milk', 'dairy', 'vegetable', 'meat'] },
    { agentKey: 'taxi_mobility', keywords: ['taxi', 'cab', 'ride', 'uber', 'ola', 'rapido', 'bike taxi', 'car rental', 'travels', 'transport', 'logistics', 'courier', 'fleet', 'parcel', 'ambulance'] },
    { agentKey: 'services', keywords: ['salon', 'spa', 'home service', 'urban company', 'urbanclap', 'booking', 'hotel', 'clinic', 'doctor', 'service app', 'plumber', 'repair', 'laundry', 'gym'] },
    { agentKey: 'ecommerce', keywords: ['ecommerce', 'e commerce', 'online store', 'shopify', 'woocommerce', 'online shop', 'website', 'catalogue', 'catalog', 'store app', 'd2c'] },
    { agentKey: 'custom_projects', keywords: ['custom', 'software', 'crm', 'erp', 'ai', 'chatbot', 'mvp', 'startup', 'saas', 'portal', 'dashboard', 'blockchain', 'app development', 'mobile app'] },
  ],
  fallbackAgentKey: 'custom_projects',
};

const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'yahoo.in', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'rediffmail.com', 'icloud.com', 'me.com', 'aol.com', 'protonmail.com', 'proton.me', 'zoho.com', 'zohomail.in', 'ymail.com', 'mail.com', 'gmx.com']);

/** The company website implied by a work email (none for Gmail, Yahoo and the like). */
export function websiteFromEmail(email?: string | null): string | null {
  const d = email?.split('@')[1]?.trim().toLowerCase();
  if (!d || FREE_MAIL.has(d) || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) return null;
  return `https://${d}/`;
}

const DIAL_CODES: [string, string][] = [
  ['+971', 'United Arab Emirates'], ['+966', 'Saudi Arabia'], ['+974', 'Qatar'], ['+965', 'Kuwait'], ['+973', 'Bahrain'], ['+968', 'Oman'], ['+977', 'Nepal'], ['+880', 'Bangladesh'],
  ['+234', 'Nigeria'], ['+254', 'Kenya'], ['+353', 'Ireland'], ['+20', 'Egypt'], ['+27', 'South Africa'], ['+33', 'France'], ['+34', 'Spain'], ['+39', 'Italy'], ['+31', 'Netherlands'],
  ['+44', 'United Kingdom'], ['+49', 'Germany'], ['+60', 'Malaysia'], ['+61', 'Australia'], ['+62', 'Indonesia'], ['+63', 'Philippines'], ['+64', 'New Zealand'], ['+65', 'Singapore'],
  ['+66', 'Thailand'], ['+84', 'Vietnam'], ['+91', 'India'], ['+92', 'Pakistan'], ['+94', 'Sri Lanka'], ['+1', 'United States'],
];
/** Best guess from the dialling code (+1 is also Canada); null when we do not know it. */
export const countryFromPhone = (e164: string | null | undefined) => (e164 ? (DIAL_CODES.find(([c]) => e164.startsWith(c))?.[1] ?? null) : null);
