'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pause, Play, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, Checkbox, ConfirmButton, Dialog, Empty, ErrorBox, Field, Input, Notice, Select, Spinner, Table, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { label, statusTone, tempTone } from '@/lib/labels';
import { Link, useDesk } from '@/lib/nav';
import { useCan } from '@/lib/session';
import { pct } from '@/lib/whatsapp';
import { Pages } from './people';
import { allFilled, Bubble, TemplatePicker, usable, useTemplates } from './templates';
import type { Audience, Campaign, Overview } from './types';

const STATUS_NAME = { DRAFT: 'Not started', ACTIVE: 'Running', PAUSED: 'Paused', DONE: 'Finished' } as const;
const STATUS_TONE = { DRAFT: 'gray', ACTIVE: 'green', PAUSED: 'amber', DONE: 'gray' } as const;

interface Person { id: string; name: string | null; companyName: string; phone: string; temperature: string; status: string; reason: string | null; replied: boolean; conversationId: string | null; leadId: string }

export function Campaigns({ o, onNeedPeople, onNeedTemplates }: { o: Overview; onNeedPeople: () => void; onNeedTemplates: () => void }) {
  const desk = useDesk();
  const can = useCan();
  const [making, setMaking] = useState(false);
  const q = useQuery({ queryKey: ['whatsapp', 'campaigns', desk], queryFn: () => api.get<Campaign[]>('whatsapp/campaigns'), refetchInterval: 15_000 });
  const manage = can('campaigns:manage');
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  return (
    <div className="space-y-3">
      {manage && (
        <div className="flex justify-end">
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setMaking(true)}>New campaign</Button>
        </div>
      )}
      {q.data?.length ? (
        q.data.map((c) => <CampaignCard key={c.id} c={c} o={o} manage={manage} />)
      ) : (
        <Card>
          <Empty title="No campaigns yet">A campaign sends one approved template to people who agreed to WhatsApp messages, a few at a time.</Empty>
        </Card>
      )}
      {making && <NewCampaign o={o} onClose={() => setMaking(false)} onNeedPeople={onNeedPeople} onNeedTemplates={onNeedTemplates} />}
    </div>
  );
}

function CampaignCard({ c, o, manage }: { c: Campaign; o: Overview; manage: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const can = useCan();
  const [people, setPeople] = useState(false);
  const r = c.results;
  const act = async (path: string, done: string, remove = false) => {
    try {
      await (remove ? api.del(path) : api.post(path, {}));
      toast(done, 'ok');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      qc.invalidateQueries({ queryKey: ['whatsapp'] });
    }
  };
  const facts = [
    o.agents.find((a) => a.key === c.agentKey)?.name ?? 'Everyone who agreed',
    `up to ${c.dailyLimit} a day`,
    c.autoEnroll ? 'adds new people by itself' : null,
    c.followUpTemplate ? `one reminder after ${c.followUpAfterDays} days` : null,
    r?.waiting ? `${r.waiting} waiting` : null,
    r?.skipped ? `${r.skipped} left out` : null,
  ].filter(Boolean);
  const numbers: [string, number, string?][] = r
    ? [
        ['Sent', r.sent, `of ${r.people} people`],
        ['Delivered', r.delivered, pct(r.delivered, r.sent)],
        ['Read', r.read, pct(r.read, r.sent)],
        ['Replied', r.replied, pct(r.replied, r.sent)],
        ['Hot leads', r.hot, r.warm ? `${r.warm} warm` : undefined],
        ['Meetings', r.meetings],
        ['Asked to stop', r.stopped, pct(r.stopped, r.sent)],
        ['Failed', r.failed],
      ]
    : [];
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{c.name}</span>
            <Badge tone={STATUS_TONE[c.status]}>{STATUS_NAME[c.status]}</Badge>
          </div>
          <p className="mt-1 text-xs text-fg-muted">{facts.join(' · ')}</p>
        </div>
        {manage && (
          <div className="flex gap-2">
            {c.status === 'ACTIVE' && <Button icon={<Pause className="size-4" />} onClick={() => act(`whatsapp/campaigns/${c.id}/pause`, 'Paused')}>Pause</Button>}
            {(c.status === 'DRAFT' || c.status === 'PAUSED') && can('approvals:decide') && (
              <ConfirmButton
                variant="primary"
                icon={<Play className="size-4" />}
                title={`Start "${c.name}"?`}
                confirmLabel="Start sending"
                body={
                  <div className="space-y-2 text-sm">
                    <p>People who agreed to WhatsApp messages get this, up to {c.dailyLimit} a day, in working hours:</p>
                    <Bubble text={c.template.body} />
                    <p className="text-fg-muted">WhatsApp or your provider may charge for each message. You can pause at any time.</p>
                  </div>
                }
                onConfirm={() => act(`whatsapp/campaigns/${c.id}/start`, 'Started')}
              >
                {c.status === 'PAUSED' ? 'Continue' : 'Start'}
              </ConfirmButton>
            )}
            {c.status === 'DRAFT' && (
              <ConfirmButton danger icon={<Trash2 className="size-4" />} title="Delete this campaign?" body="It never started, so nothing was sent." confirmLabel="Delete" onConfirm={() => act(`whatsapp/campaigns/${c.id}`, 'Deleted', true)}>
                Delete
              </ConfirmButton>
            )}
          </div>
        )}
      </div>
      {c.status === 'PAUSED' && c.pausedReason && (
        <div className="mt-3">
          <Notice tone="red">Paused automatically: {c.pausedReason}</Notice>
        </div>
      )}
      {r && r.sent + r.failed + r.skipped > 0 && (
        <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
          {numbers.map(([name, value, hint]) => (
            <div key={name}>
              <dt className="text-xs text-fg-muted">{name}</dt>
              <dd className="text-lg font-semibold tabular-nums">{value}</dd>
              {hint && <dd className="text-xs text-fg-muted">{hint}</dd>}
            </div>
          ))}
        </dl>
      )}
      {r && (
        <button type="button" className="mt-3 text-sm text-accent hover:underline" aria-expanded={people} onClick={() => setPeople(!people)}>
          {people ? 'Hide people' : `Show people (${r.people})`}
        </button>
      )}
      {people && <CampaignPeople id={c.id} />}
    </Card>
  );
}

function CampaignPeople({ id }: { id: string }) {
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ['whatsapp', 'people', id, page],
    queryFn: () => api.get<{ total: number; pageSize: number; items: Person[] }>(`whatsapp/campaigns/${id}/people?page=${page}`),
    refetchInterval: 15_000,
  });
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  return (
    <div className="mt-3">
      <Table>
        <thead><tr><th>Person</th><th>Number</th><th>Message</th><th>Lead</th><th>Chat</th></tr></thead>
        <tbody>
          {q.data.items.map((p) => (
            <tr key={p.id}>
              <td>
                <Link href={`/leads/${p.leadId}`} className="font-medium hover:underline">{p.name ?? p.companyName}</Link>
                {p.name && <div className="text-xs text-fg-muted">{p.companyName}</div>}
              </td>
              <td className="whitespace-nowrap tabular-nums">{p.phone}</td>
              <td>
                <Badge tone={p.replied ? 'violet' : statusTone(p.status)}>{p.replied ? 'Replied' : p.status === 'REJECTED' || p.status === 'SKIPPED' ? 'Left out' : label(p.status)}</Badge>
                {p.reason && <div className="mt-0.5 max-w-xs text-xs text-fg-muted">{p.reason}</div>}
              </td>
              <td><Badge tone={tempTone(p.temperature)}>{label(p.temperature)}</Badge></td>
              <td>{p.conversationId ? <Link href={`/inbox/${p.conversationId}`} className="text-accent hover:underline">Open</Link> : '–'}</td>
            </tr>
          ))}
        </tbody>
      </Table>
      <Pages page={page} total={q.data.total} size={q.data.pageSize} onPage={setPage} />
    </div>
  );
}

function NewCampaign({ o, onClose, onNeedPeople, onNeedTemplates }: { o: Overview; onClose: () => void; onNeedPeople: () => void; onNeedTemplates: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const desk = useDesk();
  const [name, setName] = useState('');
  const [agentKey, setAgentKey] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [variables, setVariables] = useState<string[]>([]);
  const [remind, setRemind] = useState(false);
  const [followId, setFollowId] = useState('');
  const [followVars, setFollowVars] = useState<string[]>([]);
  const [days, setDays] = useState(3);
  const [dailyLimit, setDailyLimit] = useState(50);
  const [autoEnroll, setAutoEnroll] = useState(false);
  const [busy, setBusy] = useState(false);
  const all = useTemplates();
  const templates = (all.data ?? []).filter(usable);
  const audience = useQuery({ queryKey: ['whatsapp', 'audience', desk, agentKey], queryFn: () => api.get<Audience>(`whatsapp/audience${agentKey ? `?agentKey=${encodeURIComponent(agentKey)}` : ''}`) });
  const example = audience.data?.example ?? null;
  const ok = name.trim() && templateId && allFilled(variables) && (!remind || (followId && allFilled(followVars))) && dailyLimit >= 1;

  const save = async () => {
    setBusy(true);
    try {
      await api.post('whatsapp/campaigns', { name, agentKey: agentKey || null, templateId, variables, followUpTemplateId: remind ? followId : null, followUpVariables: remind ? followVars : [], followUpAfterDays: days, dailyLimit, autoEnroll });
      toast('Saved. Press Start when you are ready to send.', 'ok');
      qc.invalidateQueries({ queryKey: ['whatsapp'] });
      onClose();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const go = (to: () => void) => () => {
    onClose();
    to();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="New WhatsApp campaign"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!ok} onClick={save}>Save</Button>
        </>
      }
    >
      <div className="space-y-4">
        {all.data && !templates.length && (
          <Notice tone="amber">
            No approved template yet. <button type="button" className="underline" onClick={go(onNeedTemplates)}>Go to Templates</button>
          </Notice>
        )}
        <Field label="Name (only you see it)"><Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="Taxi owners, January" /></Field>
        <Field label="Who gets it">
          <Select value={agentKey} onChange={(e) => setAgentKey(e.target.value)} options={[{ value: '', label: 'Everyone who agreed' }, ...o.agents.map((a) => ({ value: a.key, label: `Only leads of ${a.name}` }))]} />
        </Field>
        {audience.data && (
          <p className="text-sm">
            <strong>{audience.data.count}</strong> {audience.data.count === 1 ? 'person' : 'people'} can get this now.{' '}
            {!audience.data.count && <button type="button" className="text-accent underline" onClick={go(onNeedPeople)}>Add people who agreed</button>}
          </p>
        )}
        <TemplatePicker name="Template" templates={templates} id={templateId} onId={setTemplateId} values={variables} onValues={setVariables} example={example} />
        <Field label="Most messages a day"><Input type="number" min={1} max={10_000} value={dailyLimit} onChange={(e) => setDailyLimit(Number(e.target.value))} /></Field>
        <Checkbox label="Also send to people who agree later" checked={autoEnroll} onChange={setAutoEnroll} />
        <Checkbox label="Remind once when they do not answer" checked={remind} onChange={setRemind} />
        {remind && (
          <div className="space-y-3 border-l-2 border-line pl-3">
            <Field label="Days to wait"><Input type="number" min={1} max={30} value={days} onChange={(e) => setDays(Number(e.target.value))} /></Field>
            <TemplatePicker name="Reminder template" templates={templates} id={followId} onId={setFollowId} values={followVars} onValues={setFollowVars} example={example} />
          </div>
        )}
      </div>
    </Dialog>
  );
}
