'use client';

import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircle, Phone, PhoneMissed, PhoneOff, Repeat, ThumbsDown } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, Checkbox, Dialog, Empty, ErrorBox, Field, Input, Notice, PageHeader, Select, Spinner, Textarea, useToast } from '@/components/ui';
import { api, errorMessage, qs } from '@/lib/api';
import { ago } from '@/lib/format';
import { label, stageTone } from '@/lib/labels';
import { useCan } from '@/lib/session';
import { LeadsTabs } from '@/components/leads-tabs';
import { AgreedTogether, type AgreedLead, MAX_TOGETHER } from '@/components/whatsapp/agreed-together';
import { Link, useDesk } from '@/lib/nav';

type Outcome = 'whatsapp_yes' | 'call_back' | 'no_answer' | 'not_interested' | 'wrong_number';
interface CallLead {
  id: string;
  stage: string;
  totalScore: number | null;
  company: { name: string; phone: string | null; phoneE164: string | null; website: string | null; industry: string | null; city: string | null; country: string | null; address: string | null };
  market: { code: string; flag: string; name: string; timezone: string } | null;
  offering: string | null;
  briefing: string[];
  calls: { count: number; last: { outcome: Outcome; note: string; at: string; by: string | null } | null };
}

const OUTCOME_LABEL: Record<Outcome, string> = {
  whatsapp_yes: 'Agreed to WhatsApp',
  call_back: 'Call back',
  no_answer: 'No answer',
  not_interested: 'Not interested',
  wrong_number: 'Wrong number',
};

function WhatsAppDialog({ lead, onClose, onSaved }: { lead: CallLead | null; onClose: () => void; onSaved: (lead: CallLead) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [lastId, setLastId] = useState<string | null>(null);
  if (lead && lead.id !== lastId) {
    setLastId(lead.id);
    setPhone(lead.company.phoneE164 ?? lead.company.phone ?? '');
    setName('');
    setNote('');
  }
  const submit = async () => {
    if (!lead) return;
    setBusy(true);
    try {
      const r = await api.post<{ whatsappStarted: boolean; note?: string; reason?: string }>(`calls/${lead.id}/outcome`, { outcome: 'whatsapp_yes', phone: phone.trim(), contactName: name.trim() || undefined, note: note.trim() || undefined });
      toast(r.whatsappStarted ? (r.note ?? 'WhatsApp started') : (r.reason ?? 'Consent saved'), r.whatsappStarted ? 'ok' : 'error');
      qc.invalidateQueries({ queryKey: ['calls'] });
      onSaved(lead);
      onClose();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={Boolean(lead)}
      onClose={() => !busy && onClose()}
      title={`WhatsApp: ${lead?.company.name ?? ''}`}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!/^\+?[\d\s()-]{8,}$/.test(phone)} onClick={submit}>Record consent and send</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Notice tone="blue">
          <span className="text-sm">Only use this when the person clearly agreed on the call to get messages on WhatsApp. We save the date, the number and your name as proof of consent, then send your approved opening template.</span>
        </Notice>
        <Field label="WhatsApp number" hint="International format, e.g. +91 98260 12345"><Input value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <Field label="Their name (optional)"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
        <Field label="Note (optional)"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} placeholder="e.g. Owner, wants online ordering before Diwali" /></Field>
      </div>
    </Dialog>
  );
}

export default function CallListPage() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const desk = useDesk();
  const [country, setCountry] = useState('');
  const [page, setPage] = useState(1);
  const [waLead, setWaLead] = useState<CallLead | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Ticks stay while moving between pages.
  const [ticked, setTicked] = useState<AgreedLead[]>([]);
  const q = useQuery({
    queryKey: ['calls', country, page],
    queryFn: () => api.get<{ total: number; pageSize: number; items: CallLead[] }>(`calls${qs({ country: country || undefined, page: page > 1 ? page : undefined })}`),
    placeholderData: keepPreviousData,
  });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize)) : 1;
  const canWrite = can('leads:write');

  const tick = (lead: CallLead, on: boolean) => setTicked((t) => [...t.filter((x) => x.id !== lead.id), ...(on && lead.company.phoneE164 ? [{ id: lead.id, name: lead.company.name, phone: lead.company.phoneE164 }] : [])]);

  const tickable = (q.data?.items ?? []).filter((l) => l.company.phoneE164);
  const isTicked = (id: string) => ticked.some((t) => t.id === id);
  const allTicked = tickable.length > 0 && tickable.every((l) => isTicked(l.id));
  /** Everyone on this page, up to the most that can be started in one go. */
  const tickPage = (on: boolean) =>
    setTicked((t) => {
      const others = t.filter((x) => !tickable.some((l) => l.id === x.id));
      return on ? [...t, ...tickable.filter((l) => !t.some((x) => x.id === l.id)).map((l) => ({ id: l.id, name: l.company.name, phone: l.company.phoneE164! }))].slice(0, MAX_TOGETHER) : others;
    });

  const record = async (lead: CallLead, outcome: Outcome) => {
    setBusy(`${lead.id}:${outcome}`);
    try {
      await api.post(`calls/${lead.id}/outcome`, { outcome });
      toast(`${lead.company.name}: ${OUTCOME_LABEL[outcome].toLowerCase()}`);
      tick(lead, false);
      qc.invalidateQueries({ queryKey: ['calls'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <LeadsTabs />
      <PageHeader
        title="Call list"
        description="Leads with a phone number but no email. Call, then record what happened. If they agree to WhatsApp, the AI takes the chat from there."
        actions={desk === 'international' &&
          <Select
            aria-label="Country"
            value={country}
            onChange={(e) => { setCountry(e.target.value); setPage(1); }}
            options={[{ value: '', label: 'All countries' }, { value: 'AE', label: 'United Arab Emirates' }, { value: 'US', label: 'United States' }, { value: 'GB', label: 'United Kingdom' }]}
            className="w-52!"
          />
        }
      />
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data?.items.length ? (
        <Card><Empty title="Nobody to call right now" icon={<Phone className="size-8" />}>Phone-only leads appear here after research finds no email address.</Empty></Card>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-fg-muted">{q.data.total} to call. Not yet called first, then call-backs, then those who did not answer.{canWrite && ' Tick everyone who agreed to WhatsApp, on any page, then start them all with one button.'}</p>
          {canWrite && tickable.length > 0 && (
            <Card>
              <Checkbox label={<b>Tick everyone on this page ({tickable.length})</b>} checked={allTicked} disabled={!allTicked && ticked.length >= MAX_TOGETHER} onChange={tickPage} />
            </Card>
          )}
          {q.data.items.map((l) => {
            const local = l.market ? new Intl.DateTimeFormat('en-GB', { timeZone: l.market.timezone, hour: '2-digit', minute: '2-digit', weekday: 'short' }).format(new Date()) : null;
            return (
              <Card key={l.id}>
                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      {canWrite && l.company.phoneE164 && (
                        <Checkbox label={<span className="text-xs text-fg-muted">Agreed</span>} checked={isTicked(l.id)} disabled={ticked.length >= MAX_TOGETHER && !isTicked(l.id)} onChange={(on) => tick(l, on)} />
                      )}
                      {l.market && <span title={l.market.name}>{l.market.flag}</span>}
                      <Link href={`/leads/${l.id}`} className="font-medium hover:underline">{l.company.name}</Link>
                      <Badge tone={stageTone(l.stage)}>{label(l.stage)}</Badge>
                      {l.totalScore !== null && <span className="text-xs text-fg-muted">score {l.totalScore}</span>}
                      {l.calls.last && <Badge tone={l.calls.last.outcome === 'call_back' ? 'amber' : 'gray'}>{OUTCOME_LABEL[l.calls.last.outcome]} · {ago(l.calls.last.at)}</Badge>}
                    </div>
                    <div className="text-xs text-fg-muted">
                      {[l.company.industry, l.company.city, l.company.country].filter(Boolean).join(' · ')}
                      {local && <> · their time <b className="text-fg">{local}</b></>}
                      {l.offering && <> · pitch: <b className="text-fg">{l.offering}</b></>}
                    </div>
                    {l.briefing.length > 0 && (
                      <ul className="list-disc space-y-0.5 pl-5 text-sm">
                        {l.briefing.slice(0, 4).map((b, i) => <li key={i}>{b}</li>)}
                      </ul>
                    )}
                    {l.calls.last?.note && <p className="text-xs text-fg-muted">Last call{l.calls.last.by ? ` (${l.calls.last.by})` : ''}: {l.calls.last.note}</p>}
                  </div>
                  <div className="flex shrink-0 flex-col gap-2 md:max-w-88 md:items-end">
                    {l.company.phone && (
                      <a href={`tel:${l.company.phoneE164 ?? l.company.phone}`} className="inline-flex items-center gap-2 rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-fg hover:opacity-90">
                        <Phone className="size-4" /> {l.company.phone}
                      </a>
                    )}
                    {canWrite && (
                      <div className="flex flex-wrap gap-1.5 md:justify-end">
                        <Button size="sm" variant="primary" icon={<MessageCircle className="size-4" />} onClick={() => setWaLead(l)}>Agreed to WhatsApp</Button>
                        <Button size="sm" icon={<Repeat className="size-4" />} loading={busy === `${l.id}:call_back`} onClick={() => record(l, 'call_back')}>Call back</Button>
                        <Button size="sm" icon={<PhoneMissed className="size-4" />} loading={busy === `${l.id}:no_answer`} onClick={() => record(l, 'no_answer')}>No answer</Button>
                        <Button size="sm" icon={<ThumbsDown className="size-4" />} loading={busy === `${l.id}:not_interested`} onClick={() => record(l, 'not_interested')}>Not interested</Button>
                        <Button size="sm" variant="ghost" icon={<PhoneOff className="size-4" />} loading={busy === `${l.id}:wrong_number`} onClick={() => record(l, 'wrong_number')}>Wrong number</Button>
                      </div>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 text-sm">
              <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <span className="text-fg-muted">Page {page} of {pages}</span>
              <Button size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </div>
      )}
      <AgreedTogether leads={ticked} onClear={() => setTicked([])} onDone={(ids) => setTicked((t) => t.filter((x) => !ids.includes(x.id)))} />
      <WhatsAppDialog lead={waLead} onClose={() => setWaLead(null)} onSaved={(l) => tick(l, false)} />
    </>
  );
}
