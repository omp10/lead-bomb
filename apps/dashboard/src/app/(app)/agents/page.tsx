'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { OctagonX, Play } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { Badge, Card, Checkbox, ConfirmButton, ErrorBox, Notice, PageHeader, Select, Spinner, Table, useToast } from '@/components/ui';
import { api, errorMessage, qs } from '@/lib/api';
import { ago, usd } from '@/lib/format';
import { label, statusTone } from '@/lib/labels';
import { useCan, useLive } from '@/lib/session';
import { Link, usePathname, useRouter } from '@/lib/nav';

const AGENTS = ['DISCOVERY', 'RESEARCH', 'AUDIT', 'MATCHING', 'QUALIFICATION', 'CONVERSATION', 'FOLLOW_UP', 'MEETING', 'KNOWLEDGE'];
interface Control { emergencyStop: boolean; pausedAgents: string[] }
interface Run { id: string; agent: string; status: string; task: string; error: string | null; costUsd: string; attempt: number; startedAt: string | null; finishedAt: string | null; createdAt: string; output: { deferredUntil?: string; reason?: string } | null; lead: { id: string; company: { name: string } } | null }
type Queues = Record<string, { waiting: number; active: number; delayed: number; failed: number; completed: number; paused: number }>;

const duration = (r: Run) => (r.startedAt && r.finishedAt ? `${Math.max(0, Math.round((new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime()) / 100) / 10)}s` : '—');

function Control() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const live = useLive();
  const q = useQuery({ queryKey: ['agent-control'], queryFn: () => api.get<Control>('agents/control') });
  if (!q.data) return q.error ? <ErrorBox error={q.error} /> : <Spinner />;
  const stopped = live.emergencyStop ?? q.data.emergencyStop;
  const refresh = () => qc.invalidateQueries({ predicate: (x) => ['agent-control', 'overview', 'agents'].includes(String(x.queryKey[0])) });
  const setPaused = async (agent: string, paused: boolean) => {
    const next = paused ? [...new Set([...q.data!.pausedAgents, agent])] : q.data!.pausedAgents.filter((a) => a !== agent);
    try {
      await api.put('settings/agents.control', { ...q.data!, pausedAgents: next });
      toast(paused ? `${label(agent)} agent paused` : `${label(agent)} agent resumed`);
      refresh();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  return (
    <Card title="Control">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm">
          {stopped ? <Badge tone="red">Emergency stop is on</Badge> : <Badge tone="green">Agents running</Badge>}
          <span className="ml-2 text-fg-muted">{stopped ? 'Nothing is researched, sent or booked.' : 'Within budgets, limits and approval rules.'}</span>
        </div>
        {stopped
          ? can('agents:control') && (
              <ConfirmButton variant="primary" icon={<Play className="size-4" />} title="Resume all agents?" body="Queued work starts again." confirmLabel="Resume" onConfirm={async () => { await api.post('agents/control/resume'); toast('Agents resumed'); refresh(); }}>
                Resume
              </ConfirmButton>
            )
          : can('agents:emergency_stop') && (
              <ConfirmButton danger variant="danger" icon={<OctagonX className="size-4" />} title="Stop every agent now?" body="All agents pause before their next step: no research, messages, replies or bookings until someone resumes them. Jobs wait in their queues; nothing is lost." confirmLabel="Emergency stop" onConfirm={async () => { await api.post('agents/control/emergency-stop'); toast('Emergency stop is on'); refresh(); }}>
                Emergency stop
              </ConfirmButton>
            )}
      </div>
      {can('settings:manage') && (
        <div className="mt-4 border-t border-line pt-3">
          <div className="mb-2 text-xs font-medium text-fg-muted">Pause individual agents</div>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {AGENTS.map((a) => <Checkbox key={a} label={label(a)} checked={q.data!.pausedAgents.includes(a)} onChange={(v) => setPaused(a, v)} />)}
          </div>
        </div>
      )}
    </Card>
  );
}

function AgentsInner() {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const status = sp.get('status') ?? '';
  const agent = sp.get('agent') ?? '';
  const queues = useQuery({ queryKey: ['agents', 'queues'], queryFn: () => api.get<Queues>('agents/queues'), refetchInterval: 10_000 });
  const runs = useQuery({ queryKey: ['runs', status, agent], queryFn: () => api.get<Run[]>(`agents/runs${qs({ status, agent, limit: 100 })}`) });
  const set = (k: string, v: string) => router.replace(`${pathname}${qs({ status, agent, [k]: v })}`);
  const anyFailed = Object.values(queues.data ?? {}).some((q) => q.failed > 0);

  return (
    <>
      <PageHeader title="Agents" description="Every agent step is recorded here, with its cost. Failed jobs can be investigated from the run list." />
      <div className="space-y-4">
        <Control />
        <Card title="Queues" padded={false}>
          {queues.isLoading ? <Spinner /> : queues.error ? <div className="p-4"><ErrorBox error={queues.error} /></div> : (
            <Table>
              <thead><tr><th>Queue</th><th>Waiting</th><th>Running</th><th>Scheduled</th><th>Failed</th><th className="hidden sm:table-cell">Done</th></tr></thead>
              <tbody>
                {Object.entries(queues.data!).map(([name, c]) => (
                  <tr key={name}>
                    <td className="font-medium">{label(name.replace(/-/g, '_'))}</td>
                    <td className="tabular-nums">{c.waiting}</td>
                    <td className="tabular-nums">{c.active ? <Badge tone="blue">{c.active}</Badge> : 0}</td>
                    <td className="tabular-nums">{c.delayed}</td>
                    <td className="tabular-nums">{c.failed ? <Badge tone="red">{c.failed}</Badge> : 0}</td>
                    <td className="hidden tabular-nums text-fg-muted sm:table-cell">{c.completed}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
        {anyFailed && <Notice tone="gray">Failed counts include jobs kept for inspection; details are in the run list below.</Notice>}
        <Card
          title="Runs"
          padded={false}
          actions={
            <div className="flex gap-2">
              <Select aria-label="Agent" className="h-8 text-xs" value={agent} onChange={(e) => set('agent', e.target.value)} options={[{ value: '', label: 'All agents' }, ...AGENTS.map((a) => ({ value: a, label: label(a) }))]} />
              <Select aria-label="Status" className="h-8 text-xs" value={status} onChange={(e) => set('status', e.target.value)} options={[{ value: '', label: 'Any status' }, ...['RUNNING', 'SUCCEEDED', 'FAILED', 'SKIPPED', 'QUEUED'].map((s) => ({ value: s, label: label(s) }))]} />
            </div>
          }
        >
          {runs.isLoading ? <Spinner /> : runs.error ? <div className="p-4"><ErrorBox error={runs.error} /></div> : (
            <Table>
              <thead><tr><th>Task</th><th>Status</th><th className="hidden md:table-cell">Time</th><th className="hidden sm:table-cell">Cost</th><th>When</th></tr></thead>
              <tbody>
                {runs.data!.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div className="max-w-md truncate">{r.task}</div>
                      <div className="text-xs text-fg-muted">
                        {label(r.agent)}{r.attempt > 1 ? ` · attempt ${r.attempt}` : ''}
                        {r.lead && <> · <Link href={`/leads/${r.lead.id}`} className="text-accent hover:underline">{r.lead.company.name}</Link></>}
                      </div>
                      {r.error && <div className="mt-0.5 max-w-md text-xs text-red-600 dark:text-red-400">{r.error}</div>}
                      {r.status === 'SKIPPED' && r.output?.reason && <div className="mt-0.5 text-xs text-fg-muted">{r.output.reason}{r.output.deferredUntil ? ` (retry ${ago(r.output.deferredUntil)})` : ''}</div>}
                    </td>
                    <td><Badge tone={statusTone(r.status)}>{label(r.status)}</Badge></td>
                    <td className="hidden tabular-nums text-fg-muted md:table-cell">{duration(r)}</td>
                    <td className="hidden tabular-nums sm:table-cell">{Number(r.costUsd) > 0 ? usd(r.costUsd, 4) : '—'}</td>
                    <td className="whitespace-nowrap text-fg-muted">{ago(r.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}

export default function AgentsPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <AgentsInner />
    </Suspense>
  );
}
