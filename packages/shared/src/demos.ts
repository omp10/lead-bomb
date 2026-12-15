/**
 * Demo links and custom-project briefs: pure helpers shared by the worker, API and tests.
 */

export const BRIEF_FIELDS = [
  { key: 'purpose', label: 'What they want to build', list: false },
  { key: 'users', label: 'Who will use it', list: false },
  { key: 'features', label: 'Must-have features', list: true },
  { key: 'platforms', label: 'Platforms', list: true },
  { key: 'integrations', label: 'Integrations', list: true },
  { key: 'references', label: 'Reference apps or sites', list: true },
  { key: 'budget', label: 'Budget range', list: false },
  { key: 'deadline', label: 'Target launch', list: false },
  { key: 'decisionMaker', label: 'Decision maker', list: false },
] as const;

export type BriefKey = (typeof BRIEF_FIELDS)[number]['key'];
export interface ProjectBriefData {
  purpose?: string | null;
  users?: string | null;
  features?: string[];
  platforms?: string[];
  integrations?: string[];
  references?: string[];
  budget?: string | null;
  deadline?: string | null;
  decisionMaker?: string | null;
}

const known = (b: ProjectBriefData, k: BriefKey) => {
  const v = b[k];
  return Array.isArray(v) ? v.length > 0 : Boolean(v && String(v).trim());
};

/** New values win; lists are merged without duplicates (case-insensitive). Empty updates change nothing. */
export function mergeBrief(current: ProjectBriefData, update: ProjectBriefData): ProjectBriefData {
  const out: ProjectBriefData = { ...current };
  for (const f of BRIEF_FIELDS) {
    const v = update[f.key];
    if (f.list) {
      const add = (Array.isArray(v) ? v : []).map((x) => String(x).trim()).filter(Boolean);
      if (!add.length) continue;
      const list = [...((current[f.key] as string[] | undefined) ?? [])];
      for (const x of add) if (!list.some((y) => y.toLowerCase() === x.toLowerCase())) list.push(x.slice(0, 200));
      (out as Record<string, unknown>)[f.key] = list.slice(0, 30);
    } else if (typeof v === 'string' && v.trim()) {
      (out as Record<string, unknown>)[f.key] = v.trim().slice(0, 500);
    }
  }
  return out;
}

export const briefCompleteness = (b: ProjectBriefData) => Math.round((BRIEF_FIELDS.filter((f) => known(b, f.key)).length / BRIEF_FIELDS.length) * 100);
export const briefMissing = (b: ProjectBriefData) => BRIEF_FIELDS.filter((f) => !known(b, f.key));
/** Enough to scope: what and which features, plus at least 4 of the other fields. */
export const briefReady = (b: ProjectBriefData) => known(b, 'purpose') && known(b, 'features') && BRIEF_FIELDS.filter((f) => known(b, f.key)).length >= 6;
export const briefHasContent = (b: ProjectBriefData) => BRIEF_FIELDS.some((f) => known(b, f.key));

/** Plain-text brief for the sales team (copy into a proposal or email). */
export function briefText(company: string, b: ProjectBriefData) {
  const lines = [`Project brief: ${company}`, ''];
  for (const f of BRIEF_FIELDS) {
    const v = b[f.key];
    const text = Array.isArray(v) ? (v.length ? v.map((x) => `\n  - ${x}`).join('') : '') : (v ?? '');
    lines.push(`${f.label}: ${text || '(not known yet)'}`);
  }
  return lines.join('\n');
}

/** Link-preview fetchers (WhatsApp, mail scanners, social cards) must not count as a person opening a demo. */
export function isLinkPreviewBot(userAgent: string | undefined | null) {
  if (!userAgent) return true;
  return /bot|crawler|spider|preview|facebookexternalhit|whatsapp|telegram|slack|discord|skype|googleimageproxy|google-safety|proofpoint|mimecast|barracuda|outlook|microsoft office|bingpreview|headless|curl|wget|python|go-http|java\//i.test(userAgent);
}

export const DEMO_KIND_LABEL: Record<string, string> = {
  PLAY_STORE: 'Android app',
  APP_STORE: 'iPhone app',
  VIDEO: 'Demo video',
  WEB_DEMO: 'Live demo',
  BROCHURE: 'Brochure',
  PORTFOLIO: 'Portfolio',
  CASE_STUDY: 'Case study',
};

export interface MediaAttachment {
  type: 'video' | 'document';
  link: string;
  filename: string;
  caption: string;
}

/** WhatsApp accepts videos up to 16 MB; the same limit is used for PDFs. */
export const MAX_DEMO_FILE_BYTES = 16 * 1024 * 1024;

/** A PDF or MP4 can go into the chat itself. Store pages and YouTube links cannot, so they stay links. */
export function demoAttachment(d: { title: string; url: string; fileKey: string | null; fileName: string | null }, base: string, token: string): MediaAttachment | null {
  let path = d.fileKey ?? '';
  if (!path) {
    try {
      path = new URL(d.url).pathname;
    } catch {
      return null;
    }
  }
  const ext = /\.(pdf|mp4)$/i.exec(path)?.[1]?.toLowerCase();
  if (!ext) return null;
  return {
    type: ext === 'mp4' ? 'video' : 'document',
    link: d.fileKey ? `${base.replace(/\/+$/, '')}/api/v1/d/${token}/file` : d.url,
    filename: d.fileName ?? `${d.title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'demo'}.${ext}`,
    caption: d.title,
  };
}
