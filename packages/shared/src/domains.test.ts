import { describe, expect, it } from 'vitest';
import { cleanEmail, companyDedupeKey, emailRank, extractContacts, isNonCompanyDomain, normalizeCompanyName, registrableDomain } from './domains';

describe('registrableDomain', () => {
  it.each([
    ['https://www.shop.example.co.uk/path?q=1', 'example.co.uk'],
    ['http://Blog.Example.com', 'example.com'],
    ['example.in', 'example.in'],
    ['https://foo.github.io', 'foo.github.io'], // private suffix: each user is separate
    ['', null],
    [null, null],
  ])('%s → %s', (input, expected) => {
    expect(registrableDomain(input)).toBe(expected);
  });
});

describe('normalizeCompanyName', () => {
  it('strips legal suffixes, punctuation and case', () => {
    expect(normalizeCompanyName('Spice Route Foods Pvt. Ltd.')).toBe('spice route foods');
    expect(normalizeCompanyName('SPICE-ROUTE FOODS PRIVATE LIMITED')).toBe('spice route foods');
    expect(normalizeCompanyName('Café & Co')).toBe('cafe and');
  });
});

describe('companyDedupeKey', () => {
  it('prefers the domain', () => {
    expect(companyDedupeKey({ domain: 'example.com', name: 'Whatever' })).toBe('d:example.com');
  });
  it('falls back to name + location', () => {
    expect(companyDedupeKey({ name: 'Spice Route Pvt Ltd', country: 'India', city: 'Indore' })).toBe('n:spice route|india|indore');
    expect(companyDedupeKey({ name: 'spice route', country: 'india', city: 'indore' })).toBe('n:spice route|india|indore');
  });
});

describe('isNonCompanyDomain', () => {
  it('flags social networks and directories', () => {
    expect(isNonCompanyDomain('linkedin.com')).toBe(true);
    expect(isNonCompanyDomain('justdial.com')).toBe(true);
    expect(isNonCompanyDomain('spiceroute.in')).toBe(false);
    expect(isNonCompanyDomain('spiceroute.in', ['spiceroute.in'])).toBe(true);
  });
});

describe('badly read emails', () => {
  it.each([
    ['sales@teksons.comPhone', 'sales@teksons.com'],
    ['care@zivaya.comadmin', 'care@zivaya.com'],
    ['%20info@fishhouse.com', 'info@fishhouse.com'],
    ['281.846.6661otto@shop.com', 'otto@shop.com'],
    ['99spa2024@gmail.com', '99spa2024@gmail.com'],
    ['9876543210@gmail.com', '9876543210@gmail.com'],
    ['hi@studio.company', 'hi@studio.company'],
    ['hi@studio.info', 'hi@studio.info'],
    ['hi@shop.co.in', 'hi@shop.co.in'],
    ['info@yoursite.com', null],
  ])('%s → %s', (raw, want) => expect(cleanEmail(raw)).toBe(want));
  it('puts job and press inboxes last', () => expect(['hr@a.com', 'info@a.com'].sort((a, b) => emailRank(a) - emailRank(b))[0]).toBe('info@a.com'));
});

describe('extractContacts', () => {
  it('finds emails and phone numbers', () => {
    const r = extractContacts('Call +91 98765 43210 or (0731) 456-7890. Mail Info@SpiceRoute.in, logo@2x.png, you@example.com');
    expect(r.emails).toEqual(['info@spiceroute.in']);
    expect(r.phones).toContain('+919876543210');
  });
});
