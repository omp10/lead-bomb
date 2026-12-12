import { fetchJson } from './types';

export interface HunterContact {
  email: string;
  type: 'personal' | 'generic';
  confidence: number;
  firstName: string | null;
  lastName: string | null;
  position: string | null;
  sources: number;
}

interface HunterResponse {
  data?: {
    emails?: {
      value: string;
      type: 'personal' | 'generic';
      confidence: number;
      first_name: string | null;
      last_name: string | null;
      position: string | null;
      sources?: unknown[];
    }[];
  };
}

/**
 * Hunter.io Domain Search: publicly found business email addresses for a domain.
 * The free plan is small (about 25 searches a month), so the worker calls it only for
 * promising leads, and only when the campaign lists HUNTER as a source.
 */
export class HunterClient {
  readonly isMock = false;
  constructor(private readonly apiKey: string) {}

  async domainSearch(domain: string, limit = 5): Promise<HunterContact[]> {
    const params = new URLSearchParams({ domain, limit: String(limit), api_key: this.apiKey });
    const data = await fetchJson<HunterResponse>('hunter', `https://api.hunter.io/v2/domain-search?${params}`);
    return (data.data?.emails ?? []).map((e) => ({
      email: e.value,
      type: e.type,
      confidence: e.confidence,
      firstName: e.first_name,
      lastName: e.last_name,
      position: e.position,
      sources: e.sources?.length ?? 0,
    }));
  }
}
