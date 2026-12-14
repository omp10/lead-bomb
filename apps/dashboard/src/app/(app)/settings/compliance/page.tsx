'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, ConfirmButton, Empty, ErrorBox, Field, Input, PageHeader, Select, Spinner, Table, useToast } from '@/components/ui';
import { api, errorMessage, qs } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { label } from '@/lib/labels';
import { useCan } from '@/lib/session';

interface Suppression { id: string; kind: 'EMAIL' | 'PHONE' | 'DOMAIN'; value: string; reason: string; source: string | null; createdAt: string }

export default function CompliancePage() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<Suppression['kind']>('EMAIL');
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: ['suppressions', search], queryFn: () => api.get<Suppression[]>(`suppressions${qs({ search })}`), enabled: can('compliance:manage') });
  if (!can('compliance:manage')) return <ErrorBox error={new Error('You do not have access to compliance settings.')} />;

  return (
    <>
      <PageHeader title="Do-not-contact list" description="Nobody on this list is emailed or messaged again. Unsubscribes, opt-out replies, bounces and complaints are added automatically." />
      <Card title="Add manually" className="mb-4">
        <form
          className="grid gap-3 sm:grid-cols-[10rem_1fr_1fr_auto] sm:items-end"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await api.post('suppressions', { kind, value: value.trim(), ...(note.trim() ? { note: note.trim() } : {}) });
              toast('Added to the do-not-contact list');
              setValue('');
              setNote('');
              qc.invalidateQueries({ queryKey: ['suppressions'] });
            } catch (err) {
              toast(errorMessage(err), 'error');
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value as Suppression['kind'])} options={[{ value: 'EMAIL', label: 'Email' }, { value: 'PHONE', label: 'Phone' }, { value: 'DOMAIN', label: 'Whole domain' }]} /></Field>
          <Field label="Value"><Input value={value} onChange={(e) => setValue(e.target.value)} placeholder={kind === 'EMAIL' ? 'name@company.com' : kind === 'PHONE' ? '+91…' : 'company.com'} required /></Field>
          <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional, e.g. asked by phone" maxLength={500} /></Field>
          <Button type="submit" variant="primary" loading={busy} disabled={!value.trim()}>Add</Button>
        </form>
      </Card>
      <Card padded={false} title="Entries" actions={<Input aria-label="Search" className="h-8 w-56! text-xs" placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} />}>
        {q.isLoading ? (
          <Spinner />
        ) : q.error ? (
          <div className="p-4"><ErrorBox error={q.error} /></div>
        ) : !q.data?.length ? (
          <Empty title="Nobody on the list" icon={<Ban className="size-8" />} />
        ) : (
          <Table>
            <thead><tr><th>Value</th><th>Reason</th><th className="hidden md:table-cell">Source</th><th className="hidden sm:table-cell">Added</th><th /></tr></thead>
            <tbody>
              {q.data.map((s) => (
                <tr key={s.id}>
                  <td><span className="font-medium">{s.value}</span> <Badge>{label(s.kind)}</Badge></td>
                  <td><Badge tone={s.reason === 'MANUAL' ? 'gray' : 'red'}>{label(s.reason)}</Badge></td>
                  <td className="hidden max-w-xs truncate text-xs text-fg-muted md:table-cell">{s.source ?? '—'}</td>
                  <td className="hidden whitespace-nowrap text-fg-muted sm:table-cell">{fmtDateTime(s.createdAt)}</td>
                  <td className="text-right">
                    {s.reason === 'MANUAL' && (
                      <ConfirmButton size="sm" variant="ghost" title={`Remove ${s.value}?`} body="They can be contacted again. Only manual entries can be removed; opt-outs made by the person themselves stay." confirmLabel="Remove" onConfirm={async () => {
                        try {
                          await api.del(`suppressions/${s.id}`);
                          toast('Removed');
                          qc.invalidateQueries({ queryKey: ['suppressions'] });
                        } catch (e) {
                          toast(errorMessage(e), 'error');
                          throw e;
                        }
                      }}>
                        Remove
                      </ConfirmButton>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
