'use client';

import { useQuery } from '@tanstack/react-query';
import { ClipboardCheck, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { ApprovalEditor } from '@/components/approval';
import { AutoSendCard } from '@/components/auto-send';
import { Badge, Card, Empty, ErrorBox, PageHeader, Select, Spinner, Table, Tabs } from '@/components/ui';
import { api, qs } from '@/lib/api';
import { ago, fmtDateTime } from '@/lib/format';
import { label, statusTone, tempTone } from '@/lib/labels';
import { Link } from '@/lib/nav';

interface Approval {
  id: string;
  type: string;
  status: string;
  reason: string | null;
  payload: Record<string, unknown> | null;
  requestedByAgent: string | null;
  decisionNote: string | null;
  decidedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  lead: { id: string; stage: string; temperature: string; company: { name: string } } | null;
  message: { id: string; body: string; status: string; conversation: { id: string; channel: string; subject: string | null; contact: { fullName: string | null; email: string | null; phoneE164: string | null } | null } } | null;
  decidedBy: { id: string; name: string } | null;
}

const TYPES = ['FIRST_OUTREACH', 'FOLLOW_UP', 'QUOTATION', 'NEGOTIATION', 'MEETING', 'OTHER'];

export default function ApprovalsPage() {
  const [tab, setTab] = useState<'PENDING' | 'APPROVED' | 'REJECTED'>('PENDING');
  const [type, setType] = useState('');
  const q = useQuery({ queryKey: ['approvals', tab, type], queryFn: () => api.get<Approval[]>(`approvals${qs({ status: tab, type, limit: 100 })}`) });

  return (
    <>
      <PageHeader
        title="Approvals"
        description="Nothing on this list is sent or booked until a person approves it. Edit freely; your version is what goes out."
        actions={<Select aria-label="Type" value={type} onChange={(e) => setType(e.target.value)} options={[{ value: '', label: 'All types' }, ...TYPES.map((t) => ({ value: t, label: label(t) }))]} />}
      />
      <AutoSendCard />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'PENDING', label: 'Waiting' }, { value: 'APPROVED', label: 'Approved' }, { value: 'REJECTED', label: 'Rejected' }]} />
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data?.length ? (
        <Card><Empty title={tab === 'PENDING' ? 'All caught up' : 'Nothing here yet'} icon={<ClipboardCheck className="size-8" />}>{tab === 'PENDING' ? 'New drafts appear here as soon as an agent holds one.' : null}</Empty></Card>
      ) : tab === 'PENDING' ? (
        <div className="space-y-4">
          {q.data.map((a) => {
            const contact = a.message?.conversation.contact;
            return (
              <Card
                key={a.id}
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    {a.lead ? <Link href={`/leads/${a.lead.id}`} className="hover:underline">{a.lead.company.name}</Link> : 'No lead'}
                    <Badge tone="violet">{label(a.type)}</Badge>
                    {a.lead && <Badge tone={tempTone(a.lead.temperature)}>{label(a.lead.temperature)}</Badge>}
                  </span>
                }
                actions={
                  <span className="flex items-center gap-3 text-xs text-fg-muted">
                    {ago(a.createdAt)}
                    {a.message && (
                      <Link href={`/inbox/${a.message.conversation.id}`} className="inline-flex items-center gap-1 text-accent hover:underline">
                        Thread <ExternalLink className="size-3" />
                      </Link>
                    )}
                  </span>
                }
              >
                {contact && (
                  <div className="mb-3 text-xs text-fg-muted">
                    To {contact.fullName ? `${contact.fullName} · ` : ''}{a.message?.conversation.channel === 'WEBCHAT' ? 'website chat' : a.message?.conversation.channel === 'WHATSAPP' ? contact.phoneE164 : contact.email}
                    {a.expiresAt && ` · expires ${ago(a.expiresAt)}`}
                  </div>
                )}
                <ApprovalEditor approval={a} />
              </Card>
            );
          })}
        </div>
      ) : (
        <Card padded={false}>
          <Table>
            <thead>
              <tr><th>Lead</th><th>Type</th><th>Status</th><th>Decided by</th><th>When</th><th>Note</th></tr>
            </thead>
            <tbody>
              {q.data.map((a) => (
                <tr key={a.id}>
                  <td>{a.lead ? <Link href={`/leads/${a.lead.id}`} className="hover:underline">{a.lead.company.name}</Link> : '—'}</td>
                  <td>{label(a.type)}</td>
                  <td><Badge tone={statusTone(a.status)}>{label(a.status)}</Badge></td>
                  <td>{a.decidedBy?.name ?? '—'}</td>
                  <td className="whitespace-nowrap">{fmtDateTime(a.decidedAt)}</td>
                  <td className="max-w-xs truncate text-fg-muted">{a.decisionNote ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
    </>
  );
}
