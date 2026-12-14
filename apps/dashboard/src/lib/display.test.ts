import { describe, expect, it } from 'vitest';
import { issuesFromDetail } from './api';
import { label } from './labels';

describe('label', () => {
  it.each([
    ['seo', 'SEO'],
    ['CSV_IMPORT', 'CSV import'],
    ['BRAVE_SEARCH', 'Brave search'],
    ['WHATSAPP', 'WhatsApp'],
    ['OPENAI', 'OpenAI'],
    ['MEETING_BOOKED', 'Meeting booked'],
    ['AI', 'AI'],
    ['said', 'Said'], // "ai" inside a word stays as it is
    [null, '—'],
  ])('%s → %s', (input, expected) => {
    expect(label(input)).toBe(expected);
  });
});

describe('issuesFromDetail (settings validation errors)', () => {
  it('reads Zod issues sent as a JSON string', () => {
    const detail = JSON.stringify([{ code: 'too_small', path: ['dailyLimitUsd'], message: 'Too small: expected number to be >=0' }]);
    expect(issuesFromDetail(detail)).toEqual([{ path: 'dailyLimitUsd', message: 'Too small: expected number to be >=0' }]);
  });
  it('accepts an array too, and ignores anything else', () => {
    expect(issuesFromDetail([{ path: ['a', 0], message: 'bad' }])).toEqual([{ path: 'a.0', message: 'bad' }]);
    expect(issuesFromDetail('not json')).toEqual([]);
    expect(issuesFromDetail(undefined)).toEqual([]);
    expect(issuesFromDetail([{ nope: true }])).toEqual([]);
  });
});
