import type { CaseStudy, Offering } from '@appzeto/database';

/**
 * Renders a catalogue offering as a knowledge document, so answers about products come
 * from the same admin-edited data the dashboard shows. Approved for prospect use only
 * when the offering is active and verified on appzeto.com.
 */
export function offeringToKnowledge(offering: Offering & { caseStudies: CaseStudy[] }) {
  const lines: string[] = [
    `# ${offering.name}`,
    '',
    `Type: ${offering.kind === 'PRODUCT' ? 'Product (ready-made platform)' : 'Service'} — ${offering.category}`,
    '',
    offering.summary,
  ];
  if (offering.description) lines.push('', offering.description);
  if (offering.features.length) lines.push('', '## Features', '', ...offering.features.map((f) => `- ${f}`));
  if (offering.targetIndustries.length) lines.push('', '## Suitable for', '', ...offering.targetIndustries.map((i) => `- ${i}`));
  lines.push('', '## Pricing', '');
  lines.push(
    offering.pricingGuidance
      ? offering.pricingGuidance
      : 'No approved pricing is available. Do not quote prices, ranges or discounts; offer a call with the sales team for a quote.',
  );
  const approvedCases = offering.caseStudies.filter((c) => c.isApproved);
  if (approvedCases.length) {
    lines.push('', '## Approved case studies', '', ...approvedCases.map((c) => `- ${c.title} (${c.industry}): ${c.summary}`));
  }
  if (offering.websiteUrl) lines.push('', `More information: ${offering.websiteUrl}`);

  return {
    title: offering.name,
    kind: offering.kind === 'PRODUCT' ? ('PRODUCT_DOC' as const) : ('SERVICE_DOC' as const),
    content: lines.join('\n'),
    sourceUrl: offering.websiteUrl,
    isApproved: offering.isActive && offering.verifiedOnWebsite,
    isActive: offering.isActive,
  };
}
