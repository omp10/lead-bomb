'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, Checkbox, Dialog, Empty, ErrorBox, Field, Input, Notice, Select, Spinner, Table, Textarea, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { ago } from '@/lib/format';
import { Link, useDesk } from '@/lib/nav';
import { useCan } from '@/lib/session';
import { parsePeople } from '@/lib/whatsapp';
import type { Overview } from './types';

interface Row { id: string; fullName: string | null; phoneE164: string; consentStatus: string; consentSource: string | null; consentAt: string | null; companyName: string; leadId: string | null }
interface Imported { added: number; updated: number; blocked: number; problems: { row: number; reason: string }[] }

export function Pages({ page, total, size, onPage }: { page: number; total: number; size: number; onPage: (p: number) => void }) {
  const last = Math.max(1, Math.ceil(total / size));
  if (last === 1) return null;
  return (
    <div className="mt-3 flex items-center justify-between text-xs text-fg-muted">
      <span>Page {page} of {last}</span>
      <div className="flex gap-2">
        <Button size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Back</Button>
        <Button size="sm" disabled={page >= last} onClick={() => onPage(page + 1)}>Next</Button>
      </div>
    </div>
  );
}

/** Everyone whose permission is on record, with how and when they gave it. */
export function People({ o }: { o: Overview }) {
  const desk = useDesk();
  const can = useCan();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const q = useQuery({
    queryKey: ['whatsapp', 'opt-ins', desk, search, page],
    queryFn: () => api.get<{ total: number; pageSize: number; items: Row[] }>(`whatsapp/opt-ins?page=${page}&search=${encodeURIComponent(search)}`),
    placeholderData: (old) => old,
  });
  return (
    <Card padded={false}>
      <div className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="w-full max-w-xs">
          <Input aria-label="Search people" placeholder="Search name or number" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </div>
        {can('campaigns:manage') && <Button variant="primary" icon={<Upload className="size-4" />} onClick={() => setAdding(true)}>Add people who agreed</Button>}
      </div>
      {q.isLoading ? (
        <Spinner />
      ) : q.error || !q.data ? (
        <ErrorBox error={q.error} />
      ) : !q.data.items.length ? (
        <div className="p-4">
          <Empty title={search ? 'Nobody found' : 'Nobody has agreed yet'}>
            People are added when they tick WhatsApp on your enquiry form, say yes on a call (Leads → Call list), or when you add a list here. Numbers the agents found online are not used, because those people never agreed.
          </Empty>
        </div>
      ) : (
        <div className="px-4 pb-4">
          <Table>
            <thead><tr><th>Person</th><th>Number</th><th>Permission</th><th>How they agreed</th></tr></thead>
            <tbody>
              {q.data.items.map((p) => (
                <tr key={p.id}>
                  <td>
                    {p.leadId ? <Link href={`/leads/${p.leadId}`} className="font-medium hover:underline">{p.fullName ?? p.companyName}</Link> : (p.fullName ?? p.companyName)}
                    {p.fullName && <div className="text-xs text-fg-muted">{p.companyName}</div>}
                  </td>
                  <td className="whitespace-nowrap tabular-nums">{p.phoneE164}</td>
                  <td><Badge tone={p.consentStatus === 'GRANTED' ? 'green' : 'red'}>{p.consentStatus === 'GRANTED' ? 'Agreed' : 'Asked to stop'}</Badge></td>
                  <td className="max-w-sm text-xs text-fg-muted">
                    {p.consentSource ?? '–'}
                    {p.consentAt && <div>{ago(p.consentAt)}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pages page={page} total={q.data.total} size={q.data.pageSize} onPage={setPage} />
        </div>
      )}
      {adding && <AddPeople o={o} onClose={() => setAdding(false)} />}
    </Card>
  );
}

function AddPeople({ o, onClose }: { o: Overview; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState('');
  const [method, setMethod] = useState('');
  const [proof, setProof] = useState('');
  const [agreedOn, setAgreedOn] = useState('');
  const [agentKey, setAgentKey] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Imported | null>(null);
  const people = parsePeople(text);

  const save = async () => {
    setBusy(true);
    const total: Imported = { added: 0, updated: 0, blocked: 0, problems: [] };
    try {
      for (let i = 0; i < people.length; i += 200) {
        const r = await api.post<Imported>('whatsapp/opt-ins', { method, proof, agreedOn, confirmed, agentKey: agentKey || null, people: people.slice(i, i + 200) });
        total.added += r.added;
        total.updated += r.updated;
        total.blocked += r.blocked;
        total.problems.push(...r.problems.map((p) => ({ ...p, row: p.row + i })));
      }
      setResult(total);
    } catch (e) {
      const saved = total.added + total.updated;
      toast(`${errorMessage(e)}${saved ? ` (${saved} people were saved before this)` : ''}`, 'error');
    } finally {
      setBusy(false);
      qc.invalidateQueries({ queryKey: ['whatsapp'] });
    }
  };

  if (result)
    return (
      <Dialog open onClose={onClose} title="Done" footer={<Button variant="primary" onClick={onClose}>Close</Button>}>
        <ul className="space-y-1 text-sm">
          <li>{result.added} new people added</li>
          <li>{result.updated} we already knew, now marked as agreed</li>
          {result.blocked > 0 && <li>{result.blocked} left out: they asked us to stop earlier, or they work here</li>}
          {result.problems.length > 0 && <li>{result.problems.length} could not be added:</li>}
        </ul>
        {result.problems.length > 0 && (
          <ul className="mt-2 max-h-40 list-disc overflow-y-auto pl-5 text-xs text-fg-muted">
            {result.problems.map((p) => <li key={p.row}>Person {p.row}: {p.reason}</li>)}
          </ul>
        )}
      </Dialog>
    );
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title="Add people who agreed to WhatsApp messages"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!people.length || !method || proof.trim().length < 5 || !agreedOn || !confirmed} onClick={save}>
            {`Add ${people.length} ${people.length === 1 ? 'person' : 'people'}`}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Notice tone="amber">Only people who said yes to WhatsApp messages from your company. Using a bought list, or numbers from Google or a directory, can get your WhatsApp number blocked.</Notice>
        <Field label="The list" hint="Paste rows from Excel, or choose a CSV file. Columns: phone, name, company, city, email, website. Only the phone is needed.">
          <Textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder={'phone, name, company, city\n98123 45678, Asha, City Cabs, Indore'} />
        </Field>
        <input
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          aria-label="Choose a CSV file"
          className="text-sm"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) setText(await f.text());
          }}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="How did they agree?"><Select value={method} onChange={(e) => setMethod(e.target.value)} options={[{ value: '', label: 'Choose' }, ...o.methods]} /></Field>
          <Field label="When?"><Input type="date" value={agreedOn} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setAgreedOn(e.target.value)} /></Field>
          <Field label="Where is the proof?"><Input value={proof} maxLength={100} onChange={(e) => setProof(e.target.value)} placeholder="Sign-up sheet, Indore expo" /></Field>
          <Field label="Which agent talks to them?"><Select value={agentKey} onChange={(e) => setAgentKey(e.target.value)} options={[{ value: '', label: 'Not decided' }, ...o.agents.map((a) => ({ value: a.key, label: a.name }))]} /></Field>
        </div>
        <Checkbox label="Every person on this list agreed to get WhatsApp messages from us, and I can show the proof." checked={confirmed} onChange={setConfirmed} />
      </div>
    </Dialog>
  );
}
