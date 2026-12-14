import { describe, expect, it } from 'vitest';
import { mockQueries } from './discovery';

describe('mock discovery queries', () => {
  const campaign = { industries: ['restaurant', 'salon'], cities: ['Dubai', 'Sharjah'], countries: ['United Arab Emirates'] };

  it('uses only the allowed kinds and covers every industry and city', () => {
    const { queries } = mockQueries(campaign, [], 4, new Set(['places']));
    expect(queries.map((q) => q.query)).toEqual(['restaurant in Dubai', 'restaurant in Sharjah', 'salon in Dubai', 'salon in Sharjah']);
    expect(queries.every((q) => q.kind === 'places')).toBe(true);
  });

  it('skips recent queries and starts over when all were used', () => {
    expect(mockQueries(campaign, [], 2, new Set(['places']), ['restaurant in Dubai', 'Restaurant in Sharjah']).queries.map((q) => q.query)).toEqual(['salon in Dubai', 'salon in Sharjah']);
    const all = ['restaurant in Dubai', 'restaurant in Sharjah', 'salon in Dubai', 'salon in Sharjah'];
    expect(mockQueries(campaign, [], 1, new Set(['places']), all).queries[0]!.query).toBe('restaurant in Dubai');
  });

  it('puts the sales agent playbook templates first', () => {
    const templates = ['cloud kitchen Dubai', 'bakery Dubai'];
    expect(mockQueries(campaign, [], 2, new Set(['places']), [], templates).queries.map((q) => q.query)).toEqual(templates);
    // Already used templates fall back to industry x city combinations.
    expect(mockQueries(campaign, [], 1, new Set(['places']), templates, templates).queries[0]!.query).toBe('restaurant in Dubai');
  });
});
