import { CWV } from './checks';

export interface ReportFinding {
  title: string;
  category: string;
  severity: string;
  basis: 'CONFIRMED' | 'INFERRED';
  evidence: string;
  businessImpact: string;
  recommendation: string;
  sourceUrl: string | null;
  offeringName: string | null;
  top: boolean;
}

export interface ReportData {
  /** Our own company, shown as the author. */
  preparedBy: string;
  companyName: string;
  url: string;
  auditedAt: Date;
  isMock: boolean;
  summary: string;
  scores: Record<string, number>;
  vitals: Record<'desktop' | 'mobile', { lcpMs: number | null; cls: number | null; fcpMs: number | null; ttfbMs: number | null; tbtMs: number | null } | undefined>;
  mobileConditions: string;
  pagesVisited: string[];
  findings: ReportFinding[];
  screenshots: { label: string; jpeg: Buffer }[];
}

const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const SEV_COLOR: Record<string, string> = { CRITICAL: '#b42318', HIGH: '#d92d20', MEDIUM: '#dc6803', LOW: '#667085', INFO: '#98a2b3' };
const SCORE_LABELS: Record<string, string> = { performance: 'Performance', seo: 'SEO', accessibility: 'Accessibility', mobile: 'Mobile', conversion: 'Conversion', security: 'Security basics' };
const ORDER = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];

function vitalCell(value: number | null, [good, poor]: readonly [number, number], fmt: (v: number) => string) {
  if (value == null) return '<td class="na">n/a</td>';
  const cls = value <= good ? 'good' : value <= poor ? 'ni' : 'poor';
  return `<td class="${cls}">${esc(fmt(value))}</td>`;
}

/** Self-contained HTML report (screenshots embedded). Every dynamic value is escaped. */
export function renderReportHtml(r: ReportData): string {
  const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const vitalsRow = (label: string, v: ReportData['vitals']['desktop']) =>
    v
      ? `<tr><th>${label}</th>${vitalCell(v.lcpMs, CWV.lcp, sec)}${vitalCell(v.cls, CWV.cls, (x) => x.toFixed(2))}${vitalCell(v.fcpMs, CWV.fcp, sec)}${vitalCell(v.ttfbMs, CWV.ttfb, sec)}${vitalCell(v.tbtMs, CWV.tbt, (x) => `${Math.round(x)} ms`)}</tr>`
      : '';
  const sorted = [...r.findings].sort((a, b) => Number(b.top) - Number(a.top) || ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
  const findingHtml = (f: ReportFinding) => `
    <article class="finding">
      <header>
        <span class="sev" style="background:${SEV_COLOR[f.severity] ?? '#667085'}">${esc(f.severity)}</span>
        <span class="basis ${f.basis === 'CONFIRMED' ? 'measured' : 'inferred'}">${f.basis === 'CONFIRMED' ? 'Measured' : 'Observation (AI)'}</span>
        <span class="cat">${esc(f.category.replace(/_/g, ' ').toLowerCase())}</span>
        ${f.top ? '<span class="top">Priority</span>' : ''}
      </header>
      <h3>${esc(f.title)}</h3>
      <p><strong>What we found:</strong> ${esc(f.evidence)}</p>
      <p><strong>Why it matters:</strong> ${esc(f.businessImpact)}</p>
      <p><strong>Recommendation:</strong> ${esc(f.recommendation)}</p>
      ${f.offeringName ? `<p class="offer">${esc(r.preparedBy)} can help with: ${esc(f.offeringName)}</p>` : ''}
      ${f.sourceUrl ? `<p class="src">Page: ${esc(f.sourceUrl)}</p>` : ''}
    </article>`;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Website review – ${esc(r.companyName)}</title>
<style>
  :root { color-scheme: light; }
  body { font: 15px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #1d2939; max-width: 960px; margin: 0 auto; padding: 32px 24px; }
  h1 { font-size: 26px; margin: 0 0 4px; } h2 { font-size: 19px; margin: 32px 0 12px; border-bottom: 1px solid #eaecf0; padding-bottom: 6px; }
  h3 { font-size: 16px; margin: 6px 0; } .muted { color: #667085; font-size: 13px; }
  .mock { background: #fef0c7; border: 1px solid #fdb022; padding: 10px 14px; border-radius: 8px; margin: 16px 0; }
  .scores { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px; }
  .score { border: 1px solid #eaecf0; border-radius: 10px; padding: 12px; text-align: center; }
  .score b { display: block; font-size: 28px; } .score span { font-size: 12px; color: #667085; }
  table { border-collapse: collapse; width: 100%; font-size: 14px; } th, td { border: 1px solid #eaecf0; padding: 6px 10px; text-align: left; }
  td.good { color: #067647; } td.ni { color: #b54708; } td.poor { color: #b42318; font-weight: 600; } td.na { color: #98a2b3; }
  .finding { border: 1px solid #eaecf0; border-radius: 10px; padding: 14px 16px; margin: 10px 0; page-break-inside: avoid; }
  .finding p { margin: 4px 0; } .finding header { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .sev { color: #fff; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 99px; }
  .basis, .cat, .top { font-size: 11px; padding: 2px 8px; border-radius: 99px; border: 1px solid #d0d5dd; }
  .basis.measured { background: #ecfdf3; border-color: #abefc6; } .basis.inferred { background: #f4f3ff; border-color: #d9d6fe; }
  .top { background: #fef3f2; border-color: #fecdca; } .offer { color: #175cd3; } .src { color: #667085; font-size: 12px; word-break: break-all; }
  .shots { display: flex; gap: 16px; align-items: flex-start; flex-wrap: wrap; } .shots figure { margin: 0; }
  .shots img { border: 1px solid #eaecf0; border-radius: 8px; height: auto; max-width: 100%; } .shots figcaption { font-size: 12px; color: #667085; }
  footer { margin-top: 40px; font-size: 12px; color: #667085; }
</style></head>
<body>
  <h1>Website review: ${esc(r.companyName)}</h1>
  <div class="muted">${esc(r.url)} · reviewed ${esc(r.auditedAt.toISOString().slice(0, 16).replace('T', ' '))} UTC · prepared by ${esc(r.preparedBy)}</div>
  ${r.isMock ? '<div class="mock"><strong>Development mock.</strong> The summary below was generated without AI. Measured findings are real measurements of the pages listed.</div>' : ''}
  <h2>Summary</h2>
  <p>${esc(r.summary)}</p>
  <h2>Scores</h2>
  <div class="scores">${Object.entries(r.scores).map(([k, v]) => `<div class="score"><b>${esc(v)}</b><span>${esc(SCORE_LABELS[k] ?? k)}</span></div>`).join('')}</div>
  <p class="muted">Each score starts at 100 and drops for every issue found in that area, more for severe issues. They show where to look first; they are not Google Lighthouse scores.</p>
  <h2>Speed (lab measurements)</h2>
  <table><tr><th></th><th>Largest Contentful Paint</th><th>Layout shift (CLS)</th><th>First Contentful Paint</th><th>Server response (TTFB)</th><th>Blocking time</th></tr>
  ${vitalsRow('Desktop', r.vitals.desktop)}${vitalsRow('Mobile', r.vitals.mobile)}</table>
  <p class="muted">Mobile measured with ${esc(r.mobileConditions)}. Lab results vary between runs and differ from real-visitor data.</p>
  ${r.screenshots.length ? `<h2>Screenshots</h2><div class="shots">${r.screenshots.map((s) => `<figure><img src="data:image/jpeg;base64,${s.jpeg.toString('base64')}" alt="${esc(s.label)} screenshot" style="width:${s.label === 'Mobile' ? 260 : 600}px"><figcaption>${esc(s.label)}</figcaption></figure>`).join('')}</div>` : ''}
  <h2>Findings (${r.findings.length})</h2>
  ${sorted.map(findingHtml).join('\n')}
  <footer>
    <p>Pages reviewed: ${r.pagesVisited.map(esc).join(', ')}</p>
    <p>This is an automated, non-intrusive review of publicly visible pages. "Measured" items come from browser measurements and automated checks (including axe-core accessibility rules); "Observation (AI)" items are interpretations and should be confirmed. Security items only check public response headers; no security testing was performed. No forms were submitted and no logins were attempted.</p>
  </footer>
</body></html>`;
}
