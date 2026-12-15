'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { AbTests } from '@/components/ab-tests';
import { Badge, Button, Card, Dialog, Empty, ErrorBox, Field, Input, Notice, PageHeader, Select, Spinner, Tabs, Textarea, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { ago } from '@/lib/format';
import { useCan } from '@/lib/session';
import { Link } from '@/lib/nav';

interface Question {
  id: string;
  question: string;
  timesAsked: number;
  agentKey: string | null;
  status: string;
  answer: string | null;
  createdAt: string;
  answeredAt: string | null;
  lead: { id: string; company: { name: string; city: string | null } } | null;
}
interface Example {
  id: string;
  conversationId: string;
  city: string | null;
  transcript: string;
  status: string;
  note: string | null;
  createdAt: string;
  agent: { key: string; name: string } | null;
}
interface Opener {
  id: string;
  segment: string;
  angle: string;
  status: 'ACTIVE' | 'WINNER' | 'RETIRED';
  origin: string;
  createdAt: string;
  agent: { key: string; name: string };
  sent: number;
  replies: number;
  meetings: number;
}

type Tab = 'questions' | 'examples' | 'openers' | 'tests';
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '–');

export default function TeachPage() {
  const [tab, setTab] = useState<Tab>('questions');
  const questions = useQuery({ queryKey: ['teach'], queryFn: () => api.get<Question[]>('teach') });
  const examples = useQuery({ queryKey: ['examples'], queryFn: () => api.get<Example[]>('examples') });
  return (
    <div className="space-y-4">
      <PageHeader
        title="Teach the agents"
        description="The agents learn from what you approve here, not by changing the AI model. Answer a question once and every agent can use the answer. Approve a winning conversation and the agent follows its approach. Opener tests keep whichever first line gets more replies and meetings."
      />
      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'questions', label: `Questions${questions.data?.length ? ` (${questions.data.length})` : ''}` },
          { value: 'examples', label: `Winning conversations${examples.data?.length ? ` (${examples.data.length})` : ''}` },
          { value: 'openers', label: 'Opener tests' },
          { value: 'tests', label: 'Send time and demos' },
        ]}
      />
      {tab === 'questions' && <Questions q={questions} />}
      {tab === 'examples' && <Examples q={examples} />}
      {tab === 'openers' && <Openers />}
      {tab === 'tests' && <AbTests />}
    </div>
  );
}

function Questions({ q }: { q: ReturnType<typeof useQuery<Question[]>> }) {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [answering, setAnswering] = useState<Question | null>(null);
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const answered = useQuery({ queryKey: ['teach', 'answered'], queryFn: () => api.get<Question[]>('teach?status=ANSWERED') });

  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const save = async () => {
    if (!answering) return;
    setBusy(true);
    try {
      await api.post(`teach/${answering.id}/answer`, { answer });
      toast('Saved. Every agent can use this answer now.', 'ok');
      setAnswering(null);
      qc.invalidateQueries({ queryKey: ['teach'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {q.data?.length ? (
        <Card padded={false}>
          <ul>
            {q.data.map((x) => (
              <li key={x.id} className="flex flex-wrap items-start gap-3 border-b border-line px-4 py-3 last:border-0">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">“{x.question}”</div>
                  <div className="text-xs text-fg-muted">
                    {x.timesAsked > 1 ? `Asked ${x.timesAsked} times · ` : ''}
                    {x.lead ? <Link href={`/leads/${x.lead.id}`} className="hover:underline">{x.lead.company.name}</Link> : null}
                    {x.agentKey ? ` · ${x.agentKey.replace('_', ' ')} agent` : ''} · {ago(x.createdAt)}
                  </div>
                </div>
                {can('knowledge:manage') && (
                  <div className="flex gap-2">
                    <Button size="sm" variant="primary" onClick={() => { setAnswering(x); setAnswer(''); }}>Answer</Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        await api.post(`teach/${x.id}/dismiss`);
                        qc.invalidateQueries({ queryKey: ['teach'] });
                      }}
                    >
                      Not useful
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      ) : (
        <Card>
          <Empty title="No open questions">When a prospect asks something the agents cannot answer from approved information, it lands here.</Empty>
        </Card>
      )}
      {!!answered.data?.length && (
        <Card title="Answered recently" padded={false}>
          <ul>
            {answered.data.slice(0, 10).map((x) => (
              <li key={x.id} className="border-b border-line px-4 py-2 text-sm last:border-0">
                <div className="font-medium">{x.question}</div>
                <div className="text-fg-muted">{x.answer}</div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Dialog
        open={!!answering}
        onClose={() => !busy && setAnswering(null)}
        title="Teach the answer"
        footer={
          <>
            <Button onClick={() => setAnswering(null)} disabled={busy}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={answer.trim().length < 2} onClick={save}>Save answer</Button>
          </>
        }
      >
        <p className="mb-3 text-sm font-medium">“{answering?.question}”</p>
        <Field label="Answer" hint="Only what is true for every customer. It becomes approved knowledge that all agents may quote.">
          <Textarea rows={5} maxLength={4000} value={answer} onChange={(e) => setAnswer(e.target.value)} />
        </Field>
      </Dialog>
    </>
  );
}

function Examples({ q }: { q: ReturnType<typeof useQuery<Example[]>> }) {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null);
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const decide = async (id: string, approve: boolean) => {
    try {
      await api.post(`examples/${id}/${approve ? 'approve' : 'reject'}`, {});
      toast(approve ? 'Approved: the agent will follow this approach' : 'Skipped', 'ok');
      qc.invalidateQueries({ queryKey: ['examples'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  if (!q.data?.length)
    return (
      <Card>
        <Empty title="Nothing to review">When a conversation ends in a booked meeting, it appears here. Approve the good ones and the agent uses them as examples.</Empty>
      </Card>
    );
  return (
    <div className="space-y-3">
      {q.data.map((e) => (
        <Card key={e.id}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm">
              <span className="font-medium">{e.agent?.name ?? 'No agent'}</span>
              {e.city && <span className="text-fg-muted"> · {e.city}</span>}
              <span className="text-fg-muted"> · meeting booked {ago(e.createdAt)}</span>
            </div>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => setOpen(open === e.id ? null : e.id)}>{open === e.id ? 'Hide' : 'Read'} conversation</Button>
              {can('knowledge:manage') && (
                <>
                  <Button size="sm" variant="primary" onClick={() => decide(e.id, true)}>Use as example</Button>
                  <Button size="sm" variant="ghost" onClick={() => decide(e.id, false)}>Skip</Button>
                </>
              )}
            </div>
          </div>
          {open === e.id && <pre className="mt-3 max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">{e.transcript}</pre>}
        </Card>
      ))}
    </div>
  );
}

function Openers() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['openers'], queryFn: () => api.get<Opener[]>('openers') });
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ agentKey: '', city: '', angle: '' });
  const [busy, setBusy] = useState(false);
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const rows = q.data ?? [];
  const agents = [...new Map(rows.map((r) => [r.agent.key, r.agent.name])).entries()];
  const groups = new Map<string, Opener[]>();
  for (const r of rows) groups.set(`${r.agent.name} · ${r.segment.split('|')[0]}`, [...(groups.get(`${r.agent.name} · ${r.segment.split('|')[0]}`) ?? []), r]);

  return (
    <div className="space-y-3">
      <Notice tone="blue">
        Each agent tries two first lines per city. Every Monday, if one gets clearly more replies and meetings (at least 30 emails each, and a real difference, not luck), it is kept and a new challenger is tried. Openers appear once the agent sends its first emails.
      </Notice>
      {can('campaigns:manage') && agents.length > 0 && (
        <Button size="sm" onClick={() => setAdding(true)}>Suggest an opener</Button>
      )}
      {groups.size === 0 ? (
        <Card>
          <Empty title="No tests yet">They start with the first emails each agent writes.</Empty>
        </Card>
      ) : (
        [...groups.entries()].map(([name, vs]) => (
          <Card key={name} title={<span className="capitalize">{name}</span>} padded={false}>
            <ul>
              {vs.map((v) => (
                <li key={v.id} className={`flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 text-sm last:border-0 ${v.status === 'RETIRED' ? 'opacity-50' : ''}`}>
                  <Badge tone={v.status === 'WINNER' ? 'green' : v.status === 'ACTIVE' ? 'blue' : 'gray'}>{v.status === 'WINNER' ? 'Winner' : v.status === 'ACTIVE' ? 'Testing' : 'Retired'}</Badge>
                  <span className="min-w-0 flex-1">{v.angle}</span>
                  <span className="text-xs whitespace-nowrap text-fg-muted tabular-nums">
                    {v.sent} sent · {pct(v.replies, v.sent)} replied · {v.meetings} meeting{v.meetings === 1 ? '' : 's'}
                  </span>
                  {can('campaigns:manage') && v.status !== 'RETIRED' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        await api.post(`openers/${v.id}/retire`);
                        qc.invalidateQueries({ queryKey: ['openers'] });
                      }}
                    >
                      Retire
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        ))
      )}
      <Dialog
        open={adding}
        onClose={() => !busy && setAdding(false)}
        title="Suggest an opener"
        footer={
          <>
            <Button onClick={() => setAdding(false)} disabled={busy}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!form.agentKey || form.angle.trim().length < 10}
              onClick={async () => {
                setBusy(true);
                try {
                  await api.post('openers', { agentKey: form.agentKey, city: form.city || null, angle: form.angle });
                  toast('Added to the test', 'ok');
                  setAdding(false);
                  qc.invalidateQueries({ queryKey: ['openers'] });
                } catch (e) {
                  toast(errorMessage(e), 'error');
                } finally {
                  setBusy(false);
                }
              }}
            >
              Add
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Agent">
            <Select value={form.agentKey} onChange={(e) => setForm({ ...form, agentKey: e.target.value })} options={[{ value: '', label: 'Choose…' }, ...agents.map(([k, n]) => ({ value: k, label: n }))]} />
          </Field>
          <Field label="City" hint="The city the test runs in, e.g. Indore.">
            <Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
          </Field>
          <Field label="Opening angle" hint="One or two sentences the first email opens with. No prices or promises.">
            <Textarea rows={3} maxLength={600} value={form.angle} onChange={(e) => setForm({ ...form, angle: e.target.value })} />
          </Field>
        </div>
      </Dialog>
    </div>
  );
}
