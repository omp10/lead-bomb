'use client';

import { useQuery } from '@tanstack/react-query';
import { FileDown, FileText } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { label, statusTone } from '@/lib/labels';
import { Badge, Card, ErrorBox, LinkButton, Notice, Select, Spinner } from './ui';

export interface Audit {
  id: string;
  url: string;
  status: string;
  scores: Record<string, number | string> | null;
  coreWebVitals: { mobile?: Record<string, number>; desktop?: Record<string, number> } | null;
  techIndicators: { isMock?: boolean; salesAngle?: string } | null;
  screenshots: { device: string; url: string }[] | null;
  summary: string | null;
  error: string | null;
  completedAt: string | null;
  createdAt: string;
  company: { id: string; name: string; website: string | null };
  findings: { id: string; title: string; category: string; severity: string; basis: string; evidence: string; businessImpact: string; recommendation: string; confidence: number }[];
}

const SCORE_KEYS = ['performance', 'seo', 'accessibility', 'mobile', 'conversion', 'security'];
const SEV_ORDER = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
/** The API returns API paths for screenshots; the browser fetches them through /bff. */
const viaBff = (u: string) => u.replace(/^\/api\/v1\//, '/bff/');

function ScoreRing({ name, value }: { name: string; value: number }) {
  const tone = value >= 90 ? 'text-emerald-500' : value >= 50 ? 'text-amber-500' : 'text-red-500';
  const c = 2 * Math.PI * 18;
  return (
    <div className="flex flex-col items-center gap-1">
      <svg viewBox="0 0 44 44" className="size-14" aria-hidden>
        <circle cx="22" cy="22" r="18" fill="none" className="stroke-muted" strokeWidth="4" />
        <circle cx="22" cy="22" r="18" fill="none" strokeWidth="4" strokeLinecap="round" className={`stroke-current ${tone}`} strokeDasharray={`${(value / 100) * c} ${c}`} transform="rotate(-90 22 22)" />
        <text x="22" y="26" textAnchor="middle" className="fill-fg text-[11px] font-semibold">{value}</text>
      </svg>
      <span className="text-xs text-fg-muted">{label(name)}</span>
    </div>
  );
}

export function AuditView({ auditId }: { auditId: string }) {
  const q = useQuery({ queryKey: ['audit', auditId], queryFn: () => api.get<Audit>(`audits/${auditId}`), refetchInterval: (query) => (['QUEUED', 'RUNNING'].includes(query.state.data?.status ?? '') ? 4000 : false) });
  const [cat, setCat] = useState('');
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const a = q.data!;
  if (a.status !== 'SUCCEEDED') {
    return (
      <Card>
        <div className="flex items-center gap-2 text-sm"><Badge tone={statusTone(a.status)}>{label(a.status)}</Badge> {a.error ?? 'The audit is running. This page updates when it finishes.'}</div>
      </Card>
    );
  }
  const findings = [...a.findings].sort((x, y) => SEV_ORDER.indexOf(x.severity) - SEV_ORDER.indexOf(y.severity)).filter((f) => !cat || f.category === cat);
  const cats = [...new Set(a.findings.map((f) => f.category))];
  const scores = SCORE_KEYS.filter((k) => typeof a.scores?.[k] === 'number');
  return (
    <div className="space-y-4">
      {a.techIndicators?.isMock && <Notice>This audit used mock analysis (no real AI). Measured values are real; interpretations are placeholders.</Notice>}
      <Card
        title={<span className="flex items-center gap-2">Scores <span className="text-xs font-normal text-fg-muted">{a.url} · {fmtDateTime(a.completedAt)}</span></span>}
        actions={
          <>
            <LinkButton size="sm" href={`/bff/audits/${a.id}/report`} external icon={<FileText className="size-3.5" />}>Report</LinkButton>
            <LinkButton size="sm" href={`/bff/audits/${a.id}/report.pdf`} external icon={<FileDown className="size-3.5" />}>PDF</LinkButton>
          </>
        }
      >
        <div className="flex flex-wrap justify-around gap-4">{scores.map((k) => <ScoreRing key={k} name={k} value={Number(a.scores![k])} />)}</div>
        {a.summary && <div className="prose-msg mt-4 border-t border-line pt-3 text-sm">{a.summary}</div>}
        {a.techIndicators?.salesAngle && <div className="mt-3 text-sm"><span className="font-medium">Sales angle: </span>{a.techIndicators.salesAngle}</div>}
      </Card>
      {a.screenshots && a.screenshots.length > 0 && (
        <Card title="Screenshots">
          <div className="flex gap-3 overflow-x-auto">
            {a.screenshots.map((s) => (
              <a key={s.device} href={viaBff(s.url)} target="_blank" rel="noopener noreferrer" className="shrink-0">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={viaBff(s.url)} alt={`${s.device} screenshot`} className="h-56 rounded border border-line object-cover object-top" loading="lazy" />
                <div className="mt-1 text-center text-xs text-fg-muted">{label(s.device)}</div>
              </a>
            ))}
          </div>
        </Card>
      )}
      <Card
        title={`Findings (${a.findings.length})`}
        actions={<Select aria-label="Category" value={cat} onChange={(e) => setCat(e.target.value)} options={[{ value: '', label: 'All categories' }, ...cats.map((c) => ({ value: c, label: label(c) }))]} className="h-8 text-xs" />}
        padded={false}
      >
        <ul>
          {findings.map((f) => (
            <li key={f.id} className="border-b border-line px-4 py-3 last:border-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={statusTone(f.severity)}>{label(f.severity)}</Badge>
                <span className="text-sm font-medium">{f.title}</span>
                <Badge>{label(f.category)}</Badge>
                {f.basis === 'INFERRED' ? <Badge tone="violet" title="An interpretation, not a measurement">Inferred</Badge> : <Badge tone="green" title="Measured or directly observed">Confirmed</Badge>}
              </div>
              <div className="mt-1.5 grid gap-1 text-xs text-fg-muted sm:grid-cols-3">
                <div><span className="font-medium text-fg">Evidence: </span>{f.evidence}</div>
                <div><span className="font-medium text-fg">Impact: </span>{f.businessImpact}</div>
                <div><span className="font-medium text-fg">Fix: </span>{f.recommendation}</div>
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

