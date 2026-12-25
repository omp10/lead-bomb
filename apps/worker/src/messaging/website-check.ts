import type { PrismaClient } from '@appzeto/database';
import { listMetaTemplates } from '@appzeto/integrations';
import type { WorkerEnv } from '@appzeto/shared';

/** Approved wording: {{1}} the business, {{2}} one problem we measured on its website. */
export const WEBSITE_CHECK_TEMPLATE = { name: 'appzeto_website_check_english', language: 'en' } as const;
/** An older check may describe a site that has changed since. */
const MAX_AGE_DAYS = 60;

/** Problems an owner understands and can check, most convincing first. Each reads on from "here is what we found on the X website:". */
const PLAIN: [RegExp, (n: number) => string | null][] = [
  [/^Main content appears slowly on mobile \(LCP ([\d.]+) s\)$/, (n) => (n >= 5 ? `on mobile, the main content took about ${Math.round(n)} seconds to show in our test` : null)],
  [/^Site is not set up for mobile screens$/, () => 'it is not set up for mobile screens'],
  [/^Site does not use HTTPS$/, () => 'it does not use a secure (https) connection, so browsers can mark it "Not secure"'],
  [/^No direct way to contact the business from the site$/, () => 'on the pages we checked, we found no contact form, call button, WhatsApp link or email link'],
  [/^No tap-to-call or WhatsApp button$/, () => 'on the pages we checked, we found no call or WhatsApp button that works with one tap'],
  [/^Home page is heavy \(([\d.]+) MB\)$/, (n) => (n >= 5 ? `the home page is about ${Math.round(n)} MB, which makes it slow on mobile data` : null)],
  [/^Page scrolls sideways on phones$/, () => 'the page moves sideways on phones because it is wider than the screen'],
];

/** The clearest measured problem in plain words, or null when there is none worth writing about. */
export function plainWebsiteProblem(titles: string[]): string | null {
  for (const [pattern, say] of PLAIN) {
    for (const title of titles) {
      const m = pattern.exec(title);
      const text = m && say(Number(m[1] ?? 0));
      if (text) return text;
    }
  }
  return null;
}

/** The website message for this business, or null: not approved yet, no recent check, or no clear problem. */
export async function websiteCheckOpening(prisma: PrismaClient, company: { id: string; name: string }, provider: string) {
  const t = await prisma.whatsAppTemplate.findFirst({ where: { ...WEBSITE_CHECK_TEMPLATE, provider, status: 'APPROVED', unusable: null } });
  if (t?.blanks.length !== 2) return null;
  const audit = await prisma.websiteAudit.findFirst({
    where: { companyId: company.id, status: 'SUCCEEDED', createdAt: { gte: new Date(Date.now() - MAX_AGE_DAYS * 86_400_000) } },
    orderBy: { createdAt: 'desc' },
    select: { findings: { where: { basis: 'CONFIRMED' }, select: { title: true } } },
  });
  const problem = plainWebsiteProblem(audit?.findings.map((f) => f.title) ?? []);
  return problem ? { template: t, variables: ['company_name', `text:${problem}`] } : null;
}

let nextCheck = 0;

/** WhatsApp reviews templates in its own time: while one is pending, ask every ten minutes so it is used once approved. */
export async function refreshPendingTemplates(prisma: PrismaClient, env: Partial<WorkerEnv> | undefined, now = Date.now(), list = listMetaTemplates) {
  if (now < nextCheck || !env?.WHATSAPP_BUSINESS_ACCOUNT_ID || !env.WHATSAPP_ACCESS_TOKEN || !env.WHATSAPP_GRAPH_API_VERSION) return 0;
  nextCheck = now + 10 * 60_000;
  const pending = await prisma.whatsAppTemplate.findMany({ where: { provider: 'meta', status: 'PENDING' }, select: { id: true, name: true, language: true } });
  if (!pending.length) return 0;
  const found = await list({ businessAccountId: env.WHATSAPP_BUSINESS_ACCOUNT_ID, accessToken: env.WHATSAPP_ACCESS_TOKEN, graphVersion: env.WHATSAPP_GRAPH_API_VERSION });
  let changed = 0;
  for (const p of pending) {
    const t = found.find((f) => f.name === p.name && f.language === p.language);
    if (!t || t.status === 'PENDING') continue;
    await prisma.whatsAppTemplate.update({ where: { id: p.id }, data: { status: t.status, category: t.category, quality: t.quality, unusable: t.unusable } });
    changed++;
  }
  return changed;
}
