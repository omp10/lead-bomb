import { z } from 'zod';
import { COMPETITOR_TYPES } from './competitors';

/**
 * Who this installation sells for. Every prompt, email, report and screen reads it, so the
 * platform can run for any company. The defaults are Appzeto's own.
 */
export const companyProfileSchema = z.object({
  name: z.string().trim().min(2).max(60),
  /** Completes "{name} is ...": what the company is and sells, in one sentence. */
  about: z.string().trim().min(10).max(600),
  website: z.url({ protocol: /^https?$/ }).max(200).nullable(),
  basedIn: z.string().trim().min(2).max(60),
  /** Path of the logo in the panel; null shows the name instead. */
  logoUrl: z.string().regex(/^\/brand\/[\w./?=-]+$/).max(200).nullable(),
  /** Business types that sell what we sell: never searched for, never a lead. */
  competitors: z.array(z.string().trim().min(2).max(60)).max(100).default([]),
});
export type CompanyProfile = z.infer<typeof companyProfileSchema>;

export const COMPANY_DEFAULT: CompanyProfile = {
  name: 'Appzeto',
  about: 'a software company that sells ready-made delivery, ride-hailing, booking and commerce platforms, builds custom apps and websites, and offers AI solutions and digital marketing',
  website: 'https://appzeto.com',
  basedIn: 'India',
  logoUrl: '/brand/appzeto-logo.png',
  competitors: COMPETITOR_TYPES,
};

/** Fills {{company}}, {{about}} and {{base}} in prompt instructions. */
export function fillCompany(text: string, c: CompanyProfile): string {
  return text.replaceAll('{{company}}', () => c.name).replaceAll('{{about}}', () => c.about.replace(/\.$/, '')).replaceAll('{{base}}', () => c.basedIn);
}

/** The company's own web host: the only one the AI may link to, and never a prospect. */
export function companyHosts(c: CompanyProfile): string[] {
  try {
    return c.website ? [new URL(c.website).hostname.toLowerCase().replace(/^www\./, '')] : [];
  } catch {
    return [];
  }
}

/** Sender details for a newly installed company, replacing Appzeto's in the outreach policy. */
export function senderDefaults(name: string, legalName?: string | null, address?: string | null) {
  return {
    senderName: `${name} Team`.slice(0, 80),
    companyLegalName: legalName?.trim() || name,
    companyAddress: address?.trim() || '',
    aiDisclosure: `This message was written with the help of ${name}'s AI assistant. Reply any time to reach a person.`,
  };
}
