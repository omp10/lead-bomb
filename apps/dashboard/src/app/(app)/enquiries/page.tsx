'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardPaste, Phone } from 'lucide-react';
import { useState } from 'react';
import { LeadsTabs } from '@/components/leads-tabs';
import { Badge, Button, Card, Dialog, Empty, ErrorBox, Field, PageHeader, Select, Spinner, Textarea, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { PASTE_SOURCES, SOURCE_LABEL } from '@/lib/enquiries';
import { ago } from '@/lib/format';
import { label } from '@/lib/labels';
import { useCan } from '@/lib/session';
import { Link } from '@/lib/nav';

interface Enquiry {
  id: string;
  source: string;
  status: 'RECEIVED' | 'PROCESSED' | 'DUPLICATE' | 'IGNORED' | 'FAILED';
  error: string | null;
  name: string | null;
  company: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  product: string | null;
  message: string | null;
  agentKey: string | null;
  referredBy?: { name: string; phone: string } | null;
  createdAt: string;
  lead: { id: string; temperature: string; company: { name: string } } | null;
}

const STATUS_TONE = { RECEIVED: 'blue', PROCESSED: 'green', DUPLICATE: 'gray', IGNORED: 'amber', FAILED: 'red' } as const;
const STATUS_LABEL = { RECEIVED: 'Being read', PROCESSED: 'Lead created', DUPLICATE: 'Duplicate', IGNORED: 'No contact details', FAILED: 'Failed' };

export default function EnquiriesPage() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['enquiries'], queryFn: () => api.get<Enquiry[]>('enquiries?limit=100'), refetchInterval: 20_000 });
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState('');
  const [source, setSource] = useState<string>('JUSTDIAL');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      await api.post('enquiries', { source, text });
      toast('Added. The agent is reading it now.', 'ok');
      setPaste(false);
      setText('');
      qc.invalidateQueries({ queryKey: ['enquiries'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <LeadsTabs />
      <PageHeader
        title="Enquiries"
        description="Buyers who contacted us: IndiaMART (automatic), Justdial and Sulekha enquiry emails, website forms and n8n. Each becomes a lead for the right sales agent and the owner is alerted to call at once."
        actions={can('leads:write') && <Button variant="primary" icon={<ClipboardPaste className="size-4" />} onClick={() => setPaste(true)}>Paste an enquiry</Button>}
      />
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : !q.data?.length ? (
        <Card>
          <Empty title="No enquiries yet">Connect IndiaMART in Setup → Integrations, or paste a Justdial or Sulekha enquiry here.</Empty>
        </Card>
      ) : (
        <Card padded={false}>
          <ul>
            {q.data.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {e.lead ? (
                      <Link href={`/leads/${e.lead.id}`} className="font-medium hover:underline">{e.lead.company.name}</Link>
                    ) : (
                      <span className="font-medium">{e.company ?? e.name ?? 'Enquiry'}</span>
                    )}
                    <Badge>{SOURCE_LABEL[e.source] ?? e.source}</Badge>
                    <Badge tone={STATUS_TONE[e.status]}>{STATUS_LABEL[e.status]}</Badge>
                    {e.agentKey && <span className="text-xs text-fg-muted">→ {e.agentKey.replace('_', ' ')} agent</span>}
                    {e.lead && e.lead.temperature !== 'UNSCORED' && <Badge tone={e.lead.temperature === 'HOT' ? 'red' : e.lead.temperature === 'WARM' ? 'amber' : 'gray'}>{label(e.lead.temperature)}</Badge>}
                  </div>
                  <div className="truncate text-xs text-fg-muted">{[e.product, e.name && e.name !== e.company ? e.name : null, e.city, ago(e.createdAt)].filter(Boolean).join(' · ')}</div>
                  {e.referredBy && <div className="text-xs text-fg-muted">Referred by {e.referredBy.name}, {e.referredBy.phone}</div>}
                  {e.error && <div className="text-xs text-red-600 dark:text-red-400">{e.error}</div>}
                </div>
                {e.phone && (
                  <a href={`tel:${e.phone.replace(/[^\d+]/g, '')}`} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs hover:bg-muted">
                    <Phone className="size-3.5" /> {e.phone}
                  </a>
                )}
                {can('leads:write') && (e.status === 'FAILED' || e.status === 'IGNORED') && (
                  <Button
                    size="sm"
                    onClick={async () => {
                      try {
                        await api.post(`enquiries/${e.id}/retry`);
                        qc.invalidateQueries({ queryKey: ['enquiries'] });
                      } catch (err) {
                        toast(errorMessage(err), 'error');
                      }
                    }}
                  >
                    Retry
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Dialog
        open={paste}
        onClose={() => !busy && setPaste(false)}
        title="Paste an enquiry"
        footer={
          <>
            <Button onClick={() => setPaste(false)} disabled={busy}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={text.trim().length < 10} onClick={submit}>Add</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Where it came from">
            <Select value={source} onChange={(e) => setSource(e.target.value)} options={PASTE_SOURCES.map((s) => ({ value: s, label: SOURCE_LABEL[s] ?? s }))} />
          </Field>
          <Field label="Enquiry" hint="Paste the SMS, email or lead details as they are. The agent picks out the name, phone, city and requirement.">
            <Textarea rows={8} maxLength={20000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Justdial: Ravi Sharma (98765 43210) is looking for a taxi booking app in Indore..." />
          </Field>
        </div>
      </Dialog>
    </div>
  );
}
