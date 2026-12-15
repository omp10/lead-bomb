import type { Branding } from '../branding';
import { apiUrl } from './session';

let cached: { at: number; value: Branding } | null = null;

/** Company name and logo, cached for 30 s. Never blocks a page for long when the API is down. */
export async function getBranding(): Promise<Branding> {
  if (cached && Date.now() - cached.at < 30_000) return cached.value;
  try {
    const r = await fetch(apiUrl('branding'), { cache: 'no-store', signal: AbortSignal.timeout(2_000) });
    if (r.ok) cached = { at: Date.now(), value: (await r.json()) as Branding };
  } catch {
    /* keep the last known branding */
  }
  return cached?.value ?? { name: 'Sales', logoUrl: null };
}
