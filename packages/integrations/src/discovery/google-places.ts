import { type DiscoveryProvider, type DiscoveryQuery, type DiscoveryResult, fetchJson } from './types';

interface PlacesResponse {
  places?: {
    id: string;
    displayName?: { text: string };
    formattedAddress?: string;
    websiteUri?: string;
    internationalPhoneNumber?: string;
    primaryTypeDisplayName?: { text: string };
    types?: string[];
    rating?: number;
    userRatingCount?: number;
    googleMapsUri?: string;
    businessStatus?: string;
    addressComponents?: { longText?: string; types?: string[] }[];   // Google omits `types` on some components
  }[];
}

/**
 * Google Places API (New) Text Search. Only the fields below are requested; the field mask
 * decides the billing tier (website and phone are in a higher tier than basic fields), so
 * keep it minimal and keep `discovery.quotas.placesUsdPer1000` in line with Google's price list.
 */
const FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.addressComponents',
  'places.websiteUri',
  'places.internationalPhoneNumber',
  'places.primaryTypeDisplayName',
  'places.types',
  'places.rating',
  'places.userRatingCount',
  'places.googleMapsUri',
  'places.businessStatus',
].join(',');

export class GooglePlacesProvider implements DiscoveryProvider {
  readonly id = 'GOOGLE_PLACES' as const;
  readonly isMock = false;
  readonly kinds: DiscoveryQuery['kind'][] = ['places'];

  constructor(private readonly apiKey: string) {}

  async search(q: DiscoveryQuery): Promise<DiscoveryResult[]> {
    const data = await fetchJson<PlacesResponse>('google-places', 'https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': this.apiKey, 'X-Goog-FieldMask': FIELD_MASK },
      body: JSON.stringify({ textQuery: q.query.slice(0, 400), pageSize: Math.min(q.count, 20), languageCode: 'en', ...(q.countryCode ? { regionCode: q.countryCode } : {}) }),
    });
    return (data.places ?? [])
      .filter((p) => p.businessStatus !== 'CLOSED_PERMANENTLY')
      .map((p) => {
        const comp = (type: string) => p.addressComponents?.find((c) => c.types?.includes(type))?.longText ?? null;
        const name = p.displayName?.text ?? 'Unknown business';
        return {
          source: this.id,
          isMock: false,
          title: name,
          url: p.googleMapsUri ?? null,
          snippet: [p.primaryTypeDisplayName?.text, p.formattedAddress, p.rating ? `Rated ${p.rating} (${p.userRatingCount ?? 0} reviews)` : null]
            .filter(Boolean)
            .join(' · '),
          companyName: name,
          website: p.websiteUri ?? null,
          phone: p.internationalPhoneNumber ?? null,
          address: p.formattedAddress ?? null,
          city: comp('locality') ?? comp('administrative_area_level_2'),
          country: comp('country'),
          rating: p.rating ?? null,
          reviewCount: p.userRatingCount ?? null,
          categories: p.types ?? [],
        };
      });
  }
}
