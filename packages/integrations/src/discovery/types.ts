import { marketCode } from '@appzeto/shared';
export type DiscoverySourceId = 'BRAVE_SEARCH' | 'GOOGLE_PLACES' | 'HUNTER' | 'INSTAGRAM' | 'CSV_IMPORT' | 'MANUAL';

export interface DiscoveryQuery {
  query: string;
  /** 'web' and 'news' go to web search; 'places' to a local business search. */
  kind: 'web' | 'news' | 'places';
  /** ISO 3166-1 alpha-2 country code when known. */
  countryCode?: string;
  count: number;
}

export interface DiscoveryResult {
  source: DiscoverySourceId;
  /** True when produced by a development mock, never by a real provider. */
  isMock: boolean;
  title: string;
  url: string | null;
  snippet: string;
  companyName?: string;
  website?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  country?: string | null;
  rating?: number | null;
  reviewCount?: number | null;
  categories?: string[];
  publishedAt?: string | null;
}

export interface DiscoveryProvider {
  readonly id: DiscoverySourceId;
  readonly isMock: boolean;
  /** Kinds of query this provider answers. */
  readonly kinds: DiscoveryQuery['kind'][];
  search(query: DiscoveryQuery): Promise<DiscoveryResult[]>;
}

export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    message: string,
  ) {
    super(`${provider}: ${message}`);
    this.name = 'ProviderError';
  }
  /** 4xx other than 429 will not succeed on retry. */
  get retryable() {
    return this.status === 429 || this.status >= 500 || this.status === 0;
  }
}

export async function fetchJson<T>(provider: string, url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 15_000) });
  } catch (err) {
    throw new ProviderError(provider, 0, err instanceof Error ? err.message : 'network error');
  }
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 300);
    throw new ProviderError(provider, res.status, `HTTP ${res.status} ${body}`);
  }
  return (await res.json()) as T;
}

const COUNTRY_CODES: Record<string, string> = {
  india: 'IN', 'united states': 'US', usa: 'US', us: 'US', 'united kingdom': 'GB', uk: 'GB', 'great britain': 'GB',
  'united arab emirates': 'AE', uae: 'AE', 'saudi arabia': 'SA', qatar: 'QA', oman: 'OM', kuwait: 'KW', bahrain: 'BH',
  canada: 'CA', australia: 'AU', 'new zealand': 'NZ', singapore: 'SG', malaysia: 'MY', indonesia: 'ID', nigeria: 'NG',
  kenya: 'KE', 'south africa': 'ZA', germany: 'DE', france: 'FR', netherlands: 'NL', ireland: 'IE', nepal: 'NP',
  bangladesh: 'BD', 'sri lanka': 'LK', philippines: 'PH', egypt: 'EG',
};

export function countryCode(country?: string | null): string | undefined {
  if (!country) return undefined;
  const c = country.trim();
  if (/^[A-Za-z]{2}$/.test(c)) return c.toUpperCase();
  return COUNTRY_CODES[c.toLowerCase()] ?? marketCode(c);
}
