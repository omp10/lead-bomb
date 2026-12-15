import { describe, expect, it } from 'vitest';
import { COMPANY_DEFAULT, companyHosts, companyProfileSchema, fillCompany, senderDefaults } from './company';
import { renderTitle } from './meetings';

const acme = { name: 'Acme Interiors', about: 'an interior design studio.', website: 'https://www.acme.example/home', basedIn: 'India', logoUrl: null, competitors: [] };

describe('company profile', () => {
  it('has valid defaults', () => expect(companyProfileSchema.parse(COMPANY_DEFAULT)).toEqual(COMPANY_DEFAULT));
  it('fills every placeholder', () => {
    expect(fillCompany('{{company}} ({{base}}) is {{about}}. {{company}} sells.', acme)).toBe('Acme Interiors (India) is an interior design studio. Acme Interiors sells.');
  });
  it('does not treat the name as a pattern', () => expect(fillCompany('{{company}}', { ...acme, name: 'A $& B' })).toBe('A $& B'));
  it('gives the host links may go to', () => {
    expect(companyHosts(acme)).toEqual(['acme.example']);
    expect(companyHosts({ ...acme, website: null })).toEqual([]);
  });
  it('rejects logos outside the panel and unsafe websites', () => {
    expect(companyProfileSchema.safeParse({ ...acme, logoUrl: 'https://evil.example/x.png' }).success).toBe(false);
    expect(companyProfileSchema.safeParse({ ...acme, website: 'javascript:alert(1)' }).success).toBe(false);
  });
  it('builds sender details and meeting titles without Appzeto', () => {
    expect(JSON.stringify(senderDefaults('Acme', null, 'Pune'))).not.toMatch(/appzeto/i);
    expect(renderTitle('{us} × {company}: intro call', 'Spice Route', 'Acme')).toBe('Acme × Spice Route: intro call');
  });
});
