import { getDomain, getHostname } from 'tldts';

/**
 * Company identity helpers used for deduplication. The registrable domain
 * (example.co.uk, not www.shop.example.co.uk) is the strongest identity signal;
 * without a website we fall back to normalised name + location.
 */

export function registrableDomain(urlOrHost: string | null | undefined): string | null {
  if (!urlOrHost) return null;
  const input = /^[a-z]+:\/\//i.test(urlOrHost) ? urlOrHost : `https://${urlOrHost}`;
  const domain = getDomain(input, { allowPrivateDomains: true });
  return domain ? domain.toLowerCase() : null;
}

export function hostnameOf(url: string): string | null {
  return getHostname(url)?.toLowerCase() ?? null;
}

const LEGAL_SUFFIXES =
  /\b(private|pvt|limited|ltd|llp|llc|inc|incorporated|corp|corporation|co|company|gmbh|plc|pte|sdn bhd|fze|fzco|opc)\b\.?/g;

export function normalizeCompanyName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(LEGAL_SUFFIXES, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function companyDedupeKey(input: { domain?: string | null; name: string; country?: string | null; city?: string | null }): string {
  if (input.domain) return `d:${input.domain}`;
  const loc = [input.country, input.city].map((v) => (v ? normalizeCompanyName(v) : '')).join('|');
  return `n:${normalizeCompanyName(input.name)}|${loc}`;
}

export function normalizeEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const e = email.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

/**
 * Sites that are never a prospect's own website: social networks, directories, marketplaces,
 * aggregators, news and job boards. Results from them can still be *evidence* about a company
 * (e.g. a LinkedIn post announcing a launch), but they are not crawled as the company site.
 */
export const NON_COMPANY_DOMAINS = new Set([
  'facebook.com', 'instagram.com', 'linkedin.com', 'x.com', 'twitter.com', 'youtube.com', 'tiktok.com', 'pinterest.com',
  'threads.net', 'reddit.com', 'quora.com', 'medium.com', 'wikipedia.org', 'wikimedia.org',
  'google.com', 'goo.gl', 'g.page', 'apple.com', 'bing.com', 'yahoo.com',
  'justdial.com', 'indiamart.com', 'sulekha.com', 'tradeindia.com', 'yellowpages.com', 'yelp.com', 'tripadvisor.com',
  'tripadvisor.in', 'zomato.com', 'swiggy.com', 'ubereats.com', 'doordash.com', 'deliveroo.co.uk', 'talabat.com',
  'booking.com', 'makemytrip.com', 'goibibo.com', 'agoda.com', 'expedia.com', 'airbnb.com', 'oyorooms.com',
  'amazon.com', 'amazon.in', 'flipkart.com', 'ebay.com', 'etsy.com', 'shopify.com', 'play.google.com',
  'glassdoor.com', 'glassdoor.co.in', 'naukri.com', 'indeed.com', 'monster.com', 'wellfound.com', 'internshala.com',
  'crunchbase.com', 'tracxn.com', 'zaubacorp.com', 'tofler.in', 'clutch.co', 'goodfirms.co', 'upwork.com', 'fiverr.com',
  'appzeto.com',
]);

export function isNonCompanyDomain(domain: string | null, extra: string[] = []): boolean {
  if (!domain) return false;
  return NON_COMPANY_DOMAINS.has(domain) || extra.includes(domain);
}

/** Pulls business email addresses and phone numbers out of page text. Images/assets are excluded. */
/** Website templates ship with these; nobody reads them. */
const PLACEHOLDER_EMAIL = /@(?:yoursite|sitename|yourdomain|yourwebsite|example|domain|mysite|company|email)\.[a-z.]+$/i;
/** A phone number stuck to the front ("281.846.6661otto@") is cut as well. "name@site.comPhone": the next word on the page stuck to the address. Real endings such as .company stay. */
const GLUED_ENDING = /\.(com|org|net|in)(?!(?:munity|pany|puter|pare|sec|mbank|anic|work|k|c|g|fo|stitute|surance|sure|ternational|vestments|dustries|t|dia)$)[a-z]{3,}$/i;

/** Repairs an address read from page text; null when it is a placeholder. */
export function cleanEmail(raw: string): string | null {
  const email = raw.replace(/^(?:%20|%[0-9a-f]{2})+/i, '').replace(/^\.+/, '').replace(/^(?=(?:\D*\d){7})[\d.()-]{7,}(?=[a-z])/i, '').replace(GLUED_ENDING, '.$1');
  return PLACEHOLDER_EMAIL.test(email) ? null : email;
}

/** Lower is better: inboxes for jobs, press or complaints are the wrong place for a first email. */
export function emailRank(email: string): number {
  return /^(?:hr|jobs?|careers?|recruit\w*|press|media|pr|privacy|legal|accessibility|grievance\S*|giving|abuse|no-?reply|masterclass|purchase)@/i.test(email) ? 1 : 0;
}

export function extractContacts(text: string): { emails: string[]; phones: string[] } {
  const emails = new Set<string>();
  for (const m of text.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,24}/gi)) {
    const e = normalizeEmail(cleanEmail(m[0]) ?? '');
    if (e && !/\.(png|jpe?g|gif|svg|webp|css|js)$/i.test(e) && !/^(example|test|user|your|name)@/.test(e) && !e.endsWith('@example.com')) {
      emails.add(e);
    }
  }
  const phones = new Set<string>();
  for (const m of text.matchAll(/(?:\+|00)?\d[\d\s().-]{8,16}\d/g)) {
    const digits = m[0].replace(/[^\d+]/g, '');
    const count = digits.replace(/\D/g, '').length;
    if (count >= 10 && count <= 15 && !/^(19|20)\d{2}[01]\d[0-3]\d/.test(digits)) phones.add(digits);
  }
  return { emails: [...emails].slice(0, 20), phones: [...phones].slice(0, 10) };
}
