/** Labels for demos and project briefs (mirrors packages/shared/src/demos.ts; the dashboard does not import server code). */
export const BRIEF_FIELDS = [
  { key: 'purpose', label: 'What they want to build' },
  { key: 'users', label: 'Who will use it' },
  { key: 'features', label: 'Must-have features' },
  { key: 'platforms', label: 'Platforms' },
  { key: 'integrations', label: 'Integrations' },
  { key: 'references', label: 'Reference apps or sites' },
  { key: 'budget', label: 'Budget range' },
  { key: 'deadline', label: 'Target launch' },
  { key: 'decisionMaker', label: 'Decision maker' },
] as const;

export type ProjectBriefData = Partial<Record<(typeof BRIEF_FIELDS)[number]['key'], string | string[] | null>>;

export function briefText(company: string, b: ProjectBriefData) {
  const lines = [`Project brief: ${company}`, ''];
  for (const f of BRIEF_FIELDS) {
    const v = b[f.key];
    const text = Array.isArray(v) ? (v.length ? v.map((x) => `\n  - ${x}`).join('') : '') : (v ?? '');
    lines.push(`${f.label}: ${text || '(not known yet)'}`);
  }
  return lines.join('\n');
}

export const DEMO_KINDS = [
  { value: 'PLAY_STORE', label: 'Android app (Play Store)' },
  { value: 'APP_STORE', label: 'iPhone app (App Store)' },
  { value: 'VIDEO', label: 'Demo video' },
  { value: 'WEB_DEMO', label: 'Live web demo' },
  { value: 'BROCHURE', label: 'Brochure' },
  { value: 'PORTFOLIO', label: 'Portfolio piece' },
  { value: 'CASE_STUDY', label: 'Case study' },
] as const;

export const DEMO_KIND_LABEL: Record<string, string> = {
  PLAY_STORE: 'Android app',
  APP_STORE: 'iPhone app',
  VIDEO: 'Demo video',
  WEB_DEMO: 'Live demo',
  BROCHURE: 'Brochure',
  PORTFOLIO: 'Portfolio',
  CASE_STUDY: 'Case study',
};
