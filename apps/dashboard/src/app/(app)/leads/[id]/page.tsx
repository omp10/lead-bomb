'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Gauge, Mail, Pause, Play, RefreshCw, Search, Send, ShieldAlert } from 'lucide-react';
import { useParams } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { AuditView } from '@/components/audit-view';
import {
  Badge, Button, Card, ConfirmButton, Dialog, Empty, ErrorBox, Field, Input, KeyValue, MockBadge, Notice, PageHeader, Select, Spinner, Table, Tabs, Textarea, useToast,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { ago, fmtDateTime, usd } from '@/lib/format';
import { label, STAGES, stageTone, statusTone, tempTone } from '@/lib/labels';
import { useCan } from '@/lib/session';
import { BRIEF_FIELDS, briefText, DEMO_KIND_LABEL, type ProjectBriefData } from '@/lib/demos';
import type { Desk } from '@/lib/desk';
import { Link, useRightDesk } from '@/lib/nav';

interface Contact { id: string; fullName: string | null; title: string | null; email: string | null; emailStatus: string; phoneE164: string | null; consentStatus: string; consentSource: string | null; isDecisionMaker: boolean | null; source: string; sourceUrl: string | null }
interface Lead {
  /** The sides of the panel this belongs to. */
  desks: Desk[];
  id: string;
  stage: string;
  temperature: string;
  totalScore: number | null;
  intentScore: number | null;
  fitScore: number | null;
  discoverySource: string;
  sourceUrl: string | null;
  discoveredAt: string;
  qualificationReason: string | null;
  summary: string | null;
  aiPaused: boolean;
  lastContactedAt: string | null;
  nextActionAt: string | null;
  lostReason: string | null;
  primaryContactId: string | null;
  company: {
    id: string; name: string; domain: string | null; website: string | null; industry: string | null; description: string | null; country: string | null; city: string | null; address: string | null; phone: string | null;
    researchedAt: string | null;
    profile: { isMock?: boolean; summary?: string; buyingSignals?: { signal: string; strength: string; evidenceQuote?: string; sourceUrl?: string }[]; possibleNeeds?: string[]; injectionFlags?: { url: string; flag: string }[]; productsOrServices?: string[]; digitalPresence?: Record<string, unknown> } | null;
    contacts: Contact[];
    audits: { id: string; status: string; url: string; createdAt: string }[];
  };
  campaign: { id: string; name: string } | null;
  assignedTo: { id: string; name: string } | null;
  evidence: { id: string; kind: string; title: string; snippet: string | null; sourceUrl: string | null; observedAt: string; confidence: number }[];
  matches: { id: string; fitScore: number; confidence: number; rationale: string; isPrimary: boolean; offering: { id: string; name: string } }[];
  notes: { id: string; body: string; createdAt: string; author: { id: string; name: string } | null }[];
  demoLinks: { id: string; opens: number; firstOpenedAt: string | null; lastOpenedAt: string | null; createdAt: string; asset: { id: string; title: string; kind: string } }[];
  projectBrief: { data: ProjectBriefData; completeness: number; completedAt: string | null; updatedAt: string } | null;
  agentRuns: { id: string; agent: string; status: string; task: string; costUsd: string; error: string | null; createdAt: string }[];
}
interface ScoreData {
  score: {
    total: number; intentScore: number; fitScore: number; temperature: string; completeness: number; confidence: number; explanation: string; computedAt: string;
    dimensions: { dimension: string; level: string; points: number; weight: number; known: boolean; confidence: number }[];
    signals: { isMock?: boolean; ai?: Record<string, { level: string; evidence: string[]; confidence: number }>; overrides?: Record<string, { level: string; note: string; byName: string; at: string }> };
  } | null;
  history: { id: string; previousTotal: number | null; newTotal: number; previousTemperature: string | null; newTemperature: string; reason: string; createdAt: string; changedBy: { name: string } | null }[];
}

const DIMENSIONS = ['need', 'intent', 'budget', 'urgency', 'authority'];
const LEVELS = ['unknown', 'none', 'low', 'medium', 'high'];

function useLeadActions(id: string) {
  const qc = useQueryClient();
  const toast = useToast();
  return async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast(ok);
      qc.invalidateQueries({ predicate: (q) => ['lead', 'score', 'leads', 'overview', 'conversations'].includes(String(q.queryKey[0])) && (q.queryKey[1] === id || q.queryKey[0] !== 'lead') });
    } catch (e) {
      toast(errorMessage(e), 'error');
      throw e;
    }
  };
}

/* ───────── Overview tab ───────── */

function ConsentButton({ contact }: { contact: Contact }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<'GRANTED' | 'WITHDRAWN'>(contact.consentStatus === 'GRANTED' ? 'WITHDRAWN' : 'GRANTED');
  const [source, setSource] = useState('');
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Consent…</Button>
      <Dialog
        open={open}
        onClose={() => !busy && setOpen(false)}
        title="Record consent"
        footer={
          <>
            <Button onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={source.trim().length < 3}
              onClick={async () => {
                setBusy(true);
                try {
                  await api.put(`contacts/${contact.id}/consent`, { status, source: source.trim() });
                  toast('Consent recorded');
                  qc.invalidateQueries({ queryKey: ['lead'] });
                  setOpen(false);
                } catch (e) {
                  toast(errorMessage(e), 'error');
                } finally {
                  setBusy(false);
                }
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Notice tone="gray">Record only consent the person actually gave (for example on a call or a form). WhatsApp messages to them need this, outside a conversation they started.</Notice>
          <Field label="Consent">
            <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} options={[{ value: 'GRANTED', label: 'Granted' }, { value: 'WITHDRAWN', label: 'Withdrawn' }]} />
          </Field>
          <Field label="How it was given"><Input value={source} onChange={(e) => setSource(e.target.value)} placeholder="e.g. Agreed on phone call, 12 Dec" maxLength={200} /></Field>
        </div>
      </Dialog>
    </>
  );
}

function OverviewTab({ lead }: { lead: Lead }) {
  const can = useCan();
  const p = lead.company.profile;
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <div className="space-y-4 xl:col-span-2">
        <Card title={<span className="flex items-center gap-2">Summary {(p?.isMock || lead.summary?.includes('[MOCK')) && <MockBadge what="Mock AI" />}</span>}>
          <div className="prose-msg text-sm">{lead.summary ?? p?.summary ?? 'Not researched yet.'}</div>
          {lead.qualificationReason && <div className="mt-3 border-t border-line pt-3 text-xs text-fg-muted">{lead.qualificationReason}</div>}
        </Card>
        {p?.injectionFlags && p.injectionFlags.length > 0 && (
          <Notice tone="red">
            <span className="inline-flex items-center gap-1.5 font-medium"><ShieldAlert className="size-4" /> Instruction-like text was found on this website.</span> It was treated as data and ignored by the AI. ({p.injectionFlags.length} occurrence{p.injectionFlags.length > 1 ? 's' : ''})
          </Notice>
        )}
        {p?.buyingSignals && p.buyingSignals.length > 0 && (
          <Card title="Buying signals" padded={false}>
            <ul>
              {p.buyingSignals.map((s, i) => (
                <li key={i} className="border-b border-line px-4 py-2.5 last:border-0">
                  <div className="flex items-center gap-2 text-sm"><Badge tone={s.strength === 'high' ? 'green' : s.strength === 'medium' ? 'amber' : 'gray'}>{s.strength}</Badge>{s.signal}</div>
                  {s.evidenceQuote && <blockquote className="mt-1 border-l-2 border-line pl-2 text-xs text-fg-muted italic">“{s.evidenceQuote.slice(0, 300)}”</blockquote>}
                </li>
              ))}
            </ul>
          </Card>
        )}
        <Card title={`Evidence (${lead.evidence.length})`} padded={false}>
          {lead.evidence.length ? (
            <ul>
              {lead.evidence.map((e) => (
                <li key={e.id} className="border-b border-line px-4 py-2.5 last:border-0">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge>{label(e.kind)}</Badge>
                    <span className="font-medium">{e.title}</span>
                    <span className="text-xs text-fg-muted">{ago(e.observedAt)}</span>
                  </div>
                  {e.snippet && <div className="mt-1 text-xs text-fg-muted">{e.snippet.slice(0, 400)}</div>}
                  {e.sourceUrl && <a href={e.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="mt-1 inline-block max-w-full truncate text-xs text-accent hover:underline">{e.sourceUrl}</a>}
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No evidence yet" />
          )}
        </Card>
      </div>
      <div className="space-y-4">
        <Card title="Company">
          <KeyValue
            items={[
              ['Website', lead.company.website ? <a key="w" href={lead.company.website} target="_blank" rel="noopener noreferrer nofollow" className="text-accent hover:underline">{lead.company.domain ?? lead.company.website}</a> : '—'],
              ['Industry', lead.company.industry],
              ['Location', [lead.company.city, lead.company.country].filter(Boolean).join(', ') || null],
              ['Phone', lead.company.phone],
              ['Source', `${label(lead.discoverySource)} · ${ago(lead.discoveredAt)}`],
              ['Researched', lead.company.researchedAt ? ago(lead.company.researchedAt) : 'Not yet'],
              ['Campaign', lead.campaign ? <Link key="c" href={`/campaigns/${lead.campaign.id}`} className="text-accent hover:underline">{lead.campaign.name}</Link> : null],
            ]}
          />
        </Card>
        <Card title={`Contacts (${lead.company.contacts.length})`} padded={false}>
          {lead.company.contacts.length ? (
            <ul>
              {lead.company.contacts.map((c) => (
                <li key={c.id} className="border-b border-line px-4 py-2.5 text-sm last:border-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{c.fullName ?? c.email ?? c.phoneE164}</span>
                    {can('leads:write') && <ConsentButton contact={c} />}
                  </div>
                  {c.title && <div className="text-xs text-fg-muted">{c.title}</div>}
                  <div className="mt-1 flex flex-wrap gap-1">
                    {c.id === lead.primaryContactId && <Badge tone="violet">Primary</Badge>}
                    {c.email && <Badge tone={c.emailStatus === 'BOUNCED' ? 'red' : 'gray'}>{c.email} · {label(c.emailStatus)}</Badge>}
                    {c.phoneE164 && <Badge>{c.phoneE164}</Badge>}
                    <Badge tone={c.consentStatus === 'GRANTED' ? 'green' : c.consentStatus === 'WITHDRAWN' ? 'red' : 'gray'}>Consent: {label(c.consentStatus)}</Badge>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No contacts found">Only public business contacts are collected.</Empty>
          )}
        </Card>
      </div>
    </div>
  );
}

/* ───────── Score tab ───────── */

function OverrideDialog({ leadId, dimension, current, onClose }: { leadId: string; dimension: string; current?: { level: string; note: string }; onClose: () => void }) {
  const [level, setLevel] = useState(current?.level ?? 'high');
  const [note, setNote] = useState(current?.note ?? '');
  const [busy, setBusy] = useState(false);
  const act = useLeadActions(leadId);
  return (
    <Dialog
      open
      onClose={() => !busy && onClose()}
      title={`Set ${dimension} yourself`}
      footer={
        <>
          {current && (
            <Button variant="ghost" disabled={busy} onClick={async () => {
              setBusy(true);
              await act(() => api.del(`leads/${leadId}/signals/${dimension}`), 'Override removed: the evidence decides again').then(onClose, () => undefined);
              setBusy(false);
            }}>
              Remove override
            </Button>
          )}
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={note.trim().length < 3} onClick={async () => {
            setBusy(true);
            await act(() => api.put(`leads/${leadId}/signals/${dimension}`, { level, note: note.trim() }), 'Saved: the score is recalculated').then(onClose, () => undefined);
            setBusy(false);
          }}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Notice tone="gray">What you set here wins over the AI's reading until you remove it. Say what you know and how.</Notice>
        <Field label="Level"><Select value={level} onChange={(e) => setLevel(e.target.value)} options={LEVELS.map((l) => ({ value: l, label: label(l) }))} /></Field>
        <Field label="Why (required)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000} placeholder="e.g. Owner confirmed a budget of ₹3 lakh on a call" /></Field>
      </div>
    </Dialog>
  );
}

function ScoreTab({ lead }: { lead: Lead }) {
  const can = useCan();
  const q = useQuery({ queryKey: ['score', lead.id], queryFn: () => api.get<ScoreData>(`leads/${lead.id}/score`) });
  const [editing, setEditing] = useState<string | null>(null);
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const s = q.data!.score;
  if (!s) return <Card><Empty title="Not scored yet">Qualification runs after research. You can start it from the actions above.</Empty></Card>;
  const overrides = s.signals.overrides ?? {};
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <div className="space-y-4 xl:col-span-2">
        <Card title={<span className="flex items-center gap-2">Signals {s.signals.isMock && <MockBadge what="Mock AI" />}</span>} padded={false}>
          <Table>
            <thead><tr><th>Signal</th><th>Level</th><th>Points</th><th>Why</th><th /></tr></thead>
            <tbody>
              {DIMENSIONS.map((d) => {
                const dim = s.dimensions.find((x) => x.dimension === d);
                const ai = s.signals.ai?.[d];
                const ov = overrides[d];
                return (
                  <tr key={d}>
                    <td className="font-medium">{label(d)}</td>
                    <td>
                      <Badge tone={dim?.level === 'high' ? 'green' : dim?.level === 'medium' ? 'amber' : dim?.level === 'unknown' ? 'gray' : 'blue'}>{label(dim?.level ?? 'unknown')}</Badge>
                      {ov && <div className="mt-1"><Badge tone="violet" title={`${ov.byName}: ${ov.note}`}>Set by {ov.byName}</Badge></div>}
                    </td>
                    <td className="tabular-nums">{dim ? `${dim.points}/${dim.weight}` : '—'}</td>
                    <td className="min-w-48 text-xs text-fg-muted">{(() => { const why = ov ? ov.note : (ai?.evidence ?? []).slice(0, 2).join(' · ') || '—'; return <span className="line-clamp-3 [overflow-wrap:anywhere]" title={why}>{why}</span>; })()}</td>
                    <td>{can('leads:write') && <Button size="sm" variant="ghost" onClick={() => setEditing(d)}>{ov ? 'Change' : 'Set'}</Button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
        <Card title="Score history" padded={false}>
          {q.data!.history.length ? (
            <ul>
              {q.data!.history.map((h) => (
                <li key={h.id} className="border-b border-line px-4 py-2 text-sm last:border-0">
                  <span className="tabular-nums">{h.previousTotal ?? '—'} → <b>{h.newTotal}</b></span>
                  {h.previousTemperature !== h.newTemperature && <span className="ml-2 text-xs">({label(h.previousTemperature)} → {label(h.newTemperature)})</span>}
                  <div className="text-xs text-fg-muted">{h.reason} · {h.changedBy?.name ?? 'System'} · {ago(h.createdAt)}</div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No changes yet" />
          )}
        </Card>
      </div>
      <div className="space-y-4">
        <Card title="Score">
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-semibold tabular-nums">{s.total}</span>
            <span className="text-fg-muted">/ 100</span>
            <Badge tone={tempTone(s.temperature)}>{label(s.temperature)}</Badge>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-fg-muted">
            <div>Intent <b className="text-fg">{Math.round(s.intentScore)}</b></div>
            <div>Fit <b className="text-fg">{Math.round(s.fitScore)}</b></div>
            <div>Known signals <b className="text-fg">{Math.round(s.completeness * 100)}%</b></div>
            <div>Confidence <b className="text-fg">{Math.round(s.confidence * 100)}%</b></div>
          </div>
          <div className="mt-3 text-xs text-fg-muted">{s.explanation}</div>
        </Card>
        <Card title="Product fit" padded={false}>
          {lead.matches.length ? (
            <ul>
              {lead.matches.map((m) => (
                <li key={m.id} className="border-b border-line px-4 py-2.5 last:border-0">
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="font-medium">{m.offering.name}</span>
                    <span className="flex items-center gap-1.5">{m.isPrimary && <Badge tone="violet">Best fit</Badge>}<span className="tabular-nums">{Math.round(m.fitScore)}</span></span>
                  </div>
                  <div className="mt-0.5 text-xs text-fg-muted">{m.rationale}</div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No product matched yet" />
          )}
        </Card>
      </div>
      {editing && <OverrideDialog leadId={lead.id} dimension={editing} current={overrides[editing]} onClose={() => setEditing(null)} />}
    </div>
  );
}

/* ───────── Audit tab ───────── */

function AuditTab({ lead }: { lead: Lead }) {
  const can = useCan();
  const act = useLeadActions(lead.id);
  const latest = lead.company.audits[0];
  const run = (
    <ConfirmButton
      size="sm"
      icon={<Gauge className="size-3.5" />}
      title="Audit this website?"
      body="Our browser loads the public site a few times (mobile and desktop), measures speed, SEO, accessibility and basics, and writes a report. Nothing intrusive."
      confirmLabel="Run audit"
      disabled={!lead.company.website}
      onConfirm={() => act(() => api.post(`leads/${lead.id}/audit`, { force: true }), 'Audit started')}
    >
      {latest ? 'Run again' : 'Run audit'}
    </ConfirmButton>
  );
  if (!latest) return <Card><Empty title="No audit yet">{lead.company.website ? (can('leads:write') ? run : null) : 'This lead has no website.'}</Empty></Card>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-fg-muted">
        <span>Latest audit {ago(latest.createdAt)} <Badge tone={statusTone(latest.status)}>{label(latest.status)}</Badge></span>
        {can('leads:write') && run}
      </div>
      <AuditView auditId={latest.id} />
    </div>
  );
}

/* ───────── Activity tab ───────── */

function ActivityTab({ lead }: { lead: Lead }) {
  const can = useCan();
  const convs = useQuery({ queryKey: ['conversations', 'lead', lead.id], queryFn: () => api.get<{ items: { id: string; channel: string; status: string; mode: string; subject: string | null; lastMessageAt: string | null }[] }>(`conversations?leadId=${lead.id}`), enabled: can('conversations:read') });
  const meetings = useQuery({ queryKey: ['meetings', 'lead', lead.id], queryFn: () => api.get<{ id: string; status: string; startsAt: string }[]>(`meetings?leadId=${lead.id}`) });
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const act = useLeadActions(lead.id);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="space-y-4">
        <Card title="Conversations" padded={false}>
          {convs.data?.items.length ? (
            <ul>
              {convs.data.items.map((c) => (
                <li key={c.id} className="border-b border-line last:border-0">
                  <Link href={`/inbox/${c.id}`} className="flex items-center gap-2 px-4 py-2.5 text-sm hover:bg-muted/50">
                    <Mail className="size-3.5 text-fg-muted" />
                    <span className="flex-1 truncate">{c.subject ?? label(c.channel)}</span>
                    <Badge tone={statusTone(c.mode)}>{label(c.mode)}</Badge>
                    <span className="text-xs text-fg-muted">{ago(c.lastMessageAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No conversations yet" />
          )}
        </Card>
        <Card title="Meetings" padded={false}>
          {meetings.data?.length ? (
            <ul>
              {meetings.data.map((m) => (
                <li key={m.id} className="border-b border-line last:border-0">
                  <Link href={`/meetings/${m.id}`} className="flex items-center justify-between px-4 py-2.5 text-sm hover:bg-muted/50">
                    <span>{fmtDateTime(m.startsAt)}</span>
                    <Badge tone={statusTone(m.status)}>{label(m.status)}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No meetings" />
          )}
        </Card>
        <DemosAndBrief lead={lead} />
        <Card title="Agent activity" padded={false}>
          <ul>
            {lead.agentRuns.map((r) => (
              <li key={r.id} className="border-b border-line px-4 py-2 text-sm last:border-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate">{r.task}</span>
                  <Badge tone={statusTone(r.status)}>{label(r.status)}</Badge>
                </div>
                <div className="text-xs text-fg-muted">{label(r.agent)} · {ago(r.createdAt)}{Number(r.costUsd) > 0 ? ` · ${usd(r.costUsd)}` : ''}</div>
                {r.error && <div className="mt-0.5 text-xs text-red-600 dark:text-red-400">{r.error}</div>}
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <Card title="Notes">
        {can('leads:write') && (
          <form
            className="mb-4 space-y-2"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              await act(() => api.post(`leads/${lead.id}/notes`, { body: note.trim() }), 'Note added').then(() => setNote(''), () => undefined);
              setBusy(false);
            }}
          >
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="Add a note for the team…" maxLength={10000} />
            <div className="flex justify-end"><Button type="submit" size="sm" variant="primary" loading={busy} disabled={!note.trim()}>Add note</Button></div>
          </form>
        )}
        {lead.notes.length ? (
          <ul className="space-y-3">
            {lead.notes.map((n) => (
              <li key={n.id} className="rounded-md bg-muted/60 p-3">
                <div className="prose-msg text-sm">{n.body}</div>
                <div className="mt-1 text-xs text-fg-muted">{n.author?.name ?? 'System'} · {fmtDateTime(n.createdAt)}</div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="text-sm text-fg-muted">No notes yet.</div>
        )}
      </Card>
    </div>
  );
}

/* ───────── Header actions ───────── */

function StageDialog({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const [stage, setStage] = useState(lead.stage);
  const [reason, setReason] = useState(lead.lostReason ?? '');
  const [busy, setBusy] = useState(false);
  const act = useLeadActions(lead.id);
  const needsReason = stage === 'LOST' || stage === 'DISQUALIFIED';
  return (
    <Dialog
      open
      onClose={() => !busy && onClose()}
      title="Change stage"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={stage === lead.stage || (needsReason && reason.trim().length < 3)} onClick={async () => {
            setBusy(true);
            await act(() => api.patch(`leads/${lead.id}`, { stage, ...(needsReason ? { lostReason: reason.trim() } : {}) }), 'Stage updated').then(onClose, () => undefined);
            setBusy(false);
          }}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Stage"><Select value={stage} onChange={(e) => setStage(e.target.value)} options={STAGES.map((s) => ({ value: s, label: label(s) }))} /></Field>
        {needsReason && <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} /></Field>}
      </div>
    </Dialog>
  );
}

function AssignSelect({ lead }: { lead: Lead }) {
  const users = useQuery({ queryKey: ['users'], queryFn: () => api.get<{ id: string; name: string; isActive: boolean }[]>('users') });
  const act = useLeadActions(lead.id);
  if (!users.data) return null;
  return (
    <Select
      aria-label="Owner"
      className="h-9 w-44!"
      value={lead.assignedTo?.id ?? ''}
      onChange={(e) => act(() => api.patch(`leads/${lead.id}`, { assignedToId: e.target.value || null }), 'Owner updated').catch(() => undefined)}
      options={[{ value: '', label: 'Unassigned' }, ...users.data.filter((u) => u.isActive || u.id === lead.assignedTo?.id).map((u) => ({ value: u.id, label: u.name }))]}
    />
  );
}

export default function LeadPage() {
  const { id } = useParams<{ id: string }>();
  const can = useCan();
  const q = useQuery({ queryKey: ['lead', id], queryFn: () => api.get<Lead>(`leads/${id}`) });
  const [tab, setTab] = useState<'overview' | 'score' | 'audit' | 'activity'>('overview');
  const [stageOpen, setStageOpen] = useState(false);
  const act = useLeadActions(id);

  const moving = useRightDesk(q.data?.desks);
  if (q.isLoading || moving) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const l = q.data!;
  const actions: ReactNode[] = [];
  if (can('leads:write')) {
    if (can('conversations:reply') && ['QUALIFIED', 'NEW', 'UNQUALIFIED', 'NURTURING'].includes(l.stage)) {
      actions.push(
        <ConfirmButton key="out" variant="primary" icon={<Send className="size-4" />} title="Draft a first email?" body="The AI drafts a personalised first email from the research and approved material. It is held for approval before anything is sent." confirmLabel="Draft email" onConfirm={() => act(() => api.post(`leads/${id}/outreach`), 'Drafting the first email: it will appear in Approvals')}>
          Start outreach
        </ConfirmButton>,
      );
    }
    actions.push(
      <Button key="res" icon={<Search className="size-4" />} onClick={() => act(() => api.post(`leads/${id}/research`), 'Research started').catch(() => undefined)} disabled={!l.company.website}>Research</Button>,
      <Button key="q" icon={<RefreshCw className="size-4" />} onClick={() => act(() => api.post(`leads/${id}/qualify`), 'Re-scoring').catch(() => undefined)}>Re-score</Button>,
      <Button key="ai" icon={l.aiPaused ? <Play className="size-4" /> : <Pause className="size-4" />} onClick={() => act(() => api.patch(`leads/${id}`, { aiPaused: !l.aiPaused }), l.aiPaused ? 'AI resumed for this lead' : 'AI paused for this lead').catch(() => undefined)}>
        {l.aiPaused ? 'Resume AI' : 'Pause AI'}
      </Button>,
      <Button key="stage" onClick={() => setStageOpen(true)}>Stage…</Button>,
    );
  }
  if (can('leads:assign') && can('users:read')) actions.push(<AssignSelect key="assign" lead={l} />);

  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {l.company.name}
            {l.company.website && <a href={l.company.website} target="_blank" rel="noopener noreferrer nofollow" className="text-fg-muted hover:text-fg" aria-label="Open website"><ExternalLink className="size-4" /></a>}
          </span>
        }
        description={
          <span className="flex flex-wrap items-center gap-1.5">
            <Badge tone={stageTone(l.stage)}>{label(l.stage)}</Badge>
            <Badge tone={tempTone(l.temperature)}>{label(l.temperature)}{l.totalScore != null ? ` · ${l.totalScore}` : ''}</Badge>
            {l.aiPaused && <Badge tone="amber">AI paused</Badge>}
            <span>{l.assignedTo ? `Owner: ${l.assignedTo.name}` : 'No owner'}</span>
            {l.lastContactedAt && <span>· contacted {ago(l.lastContactedAt)}</span>}
            {l.lostReason && <span>· {l.lostReason}</span>}
          </span>
        }
        actions={actions}
      />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'overview', label: 'Overview' }, { value: 'score', label: 'Score & fit' }, { value: 'audit', label: 'Website audit' }, { value: 'activity', label: 'Activity & notes' }]} />
      {tab === 'overview' && <OverviewTab lead={l} />}
      {tab === 'score' && <ScoreTab lead={l} />}
      {tab === 'audit' && <AuditTab lead={l} />}
      {tab === 'activity' && <ActivityTab lead={l} />}
      {stageOpen && <StageDialog lead={l} onClose={() => setStageOpen(false)} />}
    </>
  );
}

function DemosAndBrief({ lead }: { lead: Lead }) {
  const toast = useToast();
  const b = lead.projectBrief;
  if (!lead.demoLinks.length && !b) return null;
  return (
    <>
      {lead.demoLinks.length > 0 && (
        <Card title="Demos sent" padded={false}>
          <ul>
            {lead.demoLinks.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-2 border-b border-line px-4 py-2 text-sm last:border-0">
                <span className="truncate">{DEMO_KIND_LABEL[d.asset.kind] ?? d.asset.kind}: {d.asset.title}</span>
                {d.opens > 0 ? <Badge tone="green">Opened {d.opens}x · {ago(d.lastOpenedAt)}</Badge> : <span className="text-xs text-fg-muted">Sent {ago(d.createdAt)}, not opened</span>}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {b && (
        <Card
          title={<span className="flex items-center gap-2">Project brief <Badge tone={b.completedAt ? 'green' : 'gray'}>{b.completeness}% known</Badge></span>}
          actions={
            <>
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                await navigator.clipboard.writeText(briefText(lead.company.name, b.data));
                toast('Brief copied', 'ok');
              }}
            >
              Copy brief
            </Button>
            <a href={`/brief/${lead.id}`} target="_blank" rel="noreferrer" className="text-sm text-accent hover:underline">Print or PDF</a>
            </>
          }
        >
          <dl className="space-y-1.5 text-sm">
            {BRIEF_FIELDS.map((f) => {
              const v = b.data[f.key];
              const text = Array.isArray(v) ? v.join(', ') : v;
              return (
                <div key={f.key} className="grid grid-cols-[9rem_1fr] gap-2">
                  <dt className="text-fg-muted">{f.label}</dt>
                  <dd className={text ? '' : 'text-fg-muted'}>{text || 'not known yet'}</dd>
                </div>
              );
            })}
          </dl>
        </Card>
      )}
    </>
  );
}
