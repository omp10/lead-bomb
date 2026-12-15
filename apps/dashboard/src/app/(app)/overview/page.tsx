'use client';

import { useQuery } from '@tanstack/react-query';
import { CalendarDays, Flame } from 'lucide-react';
import { Badge, Card, Empty, ErrorBox, PageHeader, Spinner, Stat } from '@/components/ui';
import { api } from '@/lib/api';
import { ago, fmtWeekdayDate, fmtTime, inr, usd } from '@/lib/format';
import { label, STAGES, stageTone } from '@/lib/labels';
import { useCan } from '@/lib/session';
import { Link } from '@/lib/nav';

interface Overview {
  stages: Record<string, number>;
  temperatures: Record<string, number>;
  hotLeads: { id: string; stage: string; totalScore: number; lastContactedAt: string | null; company: { name: string; city: string | null } }[];
  upcomingMeetings: { id: string; title: string; startsAt: string; endsAt: string; meetLink: string | null; status: string; lead: { id: string; company: { name: string } } }[];
  inbox: { awaitingReply: number; humanMode: number };
  pendingApprovals: number | null;
  failedRuns24h: number | null;
  emergencyStop: boolean;
  last7Days: { day: string; leads: number; sent: number }[];
}
interface UsageSummary {
  aiMode: string;
  today: { spentUsd: number; limitUsd: number; spentInr: number };
  month: { spentUsd: number; limitUsd: number; spentInr: number };
  alertAt: number;
}

function Bars({ data }: { data: Overview['last7Days'] }) {
  const max = Math.max(1, ...data.flatMap((d) => [d.leads, d.sent]));
  return (
    <div>
      <div className="flex h-36 items-end gap-2">
        {data.map((d) => (
          <div key={d.day} className="flex flex-1 flex-col items-center gap-1">
            <div className="flex h-28 w-full items-end justify-center gap-0.5">
              <div className="w-1/3 rounded-t bg-accent/70" style={{ height: `${(d.leads / max) * 100}%` }} title={`${d.leads} new leads`} />
              <div className="w-1/3 rounded-t bg-emerald-500/70" style={{ height: `${(d.sent / max) * 100}%` }} title={`${d.sent} messages sent`} />
            </div>
            <div className="text-[10px] text-fg-muted">{new Date(`${d.day}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short' })}</div>
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-4 text-xs text-fg-muted">
        <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm bg-accent/70" /> New leads ({data.reduce((a, d) => a + d.leads, 0)})</span>
        <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm bg-emerald-500/70" /> Messages sent ({data.reduce((a, d) => a + d.sent, 0)})</span>
      </div>
    </div>
  );
}

function Budget({ u }: { u: UsageSummary }) {
  const row = (name: string, b: UsageSummary['today']) => {
    const pct = b.limitUsd > 0 ? Math.min(100, (b.spentUsd / b.limitUsd) * 100) : 0;
    return (
      <div>
        <div className="flex justify-between text-xs">
          <span className="text-fg-muted">{name}</span>
          <span className="tabular-nums">{usd(b.spentUsd)} of {usd(b.limitUsd)} <span className="text-fg-muted">({inr(b.spentInr)})</span></span>
        </div>
        <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted">
          <div className={pct >= u.alertAt * 100 ? 'h-full bg-red-500' : 'h-full bg-emerald-500'} style={{ width: `${pct}%` }} />
        </div>
      </div>
    );
  };
  return (
    <div className="space-y-3">
      {u.aiMode === 'mock' && <Badge tone="amber">AI in mock mode: no real model calls, no cost</Badge>}
      {row('Today', u.today)}
      {row('This month', u.month)}
    </div>
  );
}

export default function OverviewPage() {
  const can = useCan();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const q = useQuery({ queryKey: ['overview', tz], queryFn: () => api.get<Overview>(`overview?tz=${encodeURIComponent(tz)}`) });
  const usage = useQuery({ queryKey: ['usage', 'summary'], queryFn: () => api.get<UsageSummary>('usage/summary'), enabled: can('usage:read') });

  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const o = q.data!;
  const active = Object.entries(o.stages).filter(([s]) => !['LOST', 'DISQUALIFIED', 'UNQUALIFIED'].includes(s)).reduce((a, [, n]) => a + n, 0);

  return (
    <>
      <PageHeader title="Overview" description="What needs attention today, and how the pipeline is moving." />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Waiting for a reply" value={o.inbox.awaitingReply} hint={o.inbox.humanMode ? `${o.inbox.humanMode} handled by a person` : 'All with the AI'} tone={o.inbox.awaitingReply ? 'amber' : undefined} href="/inbox" />
        {o.pendingApprovals !== null && <Stat label="Approvals pending" value={o.pendingApprovals} hint="Drafts and bookings to review" tone={o.pendingApprovals ? 'amber' : undefined} href="/approvals" />}
        <Stat label="Hot leads" value={o.temperatures.HOT ?? 0} hint={`${o.temperatures.WARM ?? 0} warm`} tone={(o.temperatures.HOT ?? 0) > 0 ? 'red' : undefined} href="/leads?temperature=HOT" />
        <Stat label="Meetings booked" value={o.stages.MEETING_BOOKED ?? 0} hint={`${o.upcomingMeetings.length} upcoming`} tone="green" href="/meetings" />
        {o.failedRuns24h !== null && o.failedRuns24h > 0 && <Stat label="Failed agent runs (24h)" value={o.failedRuns24h} tone="red" href="/agents?status=FAILED" />}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title="Last 7 days" className="lg:col-span-2">
          <Bars data={o.last7Days} />
        </Card>
        {usage.data ? (
          <Card title="AI and API spend" actions={<Link href="/usage" className="text-xs text-accent hover:underline">Details</Link>}>
            <Budget u={usage.data} />
          </Card>
        ) : (
          <Card title="Pipeline">
            <div className="text-2xl font-semibold">{active}</div>
            <div className="text-xs text-fg-muted">active leads</div>
          </Card>
        )}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title="Pipeline by stage" className="lg:col-span-1">
          <ul className="space-y-1.5">
            {STAGES.filter((s) => o.stages[s]).map((s) => (
              <li key={s}>
                <Link href={`/leads?stage=${s}`} className="flex items-center justify-between rounded px-1 py-0.5 text-sm hover:bg-muted">
                  <Badge tone={stageTone(s)}>{label(s)}</Badge>
                  <span className="tabular-nums text-fg-muted">{o.stages[s]}</span>
                </Link>
              </li>
            ))}
            {!Object.keys(o.stages).length && <li className="text-sm text-fg-muted">No leads yet.</li>}
          </ul>
        </Card>

        <Card title="Hot leads" padded={false}>
          {o.hotLeads.length ? (
            <ul>
              {o.hotLeads.map((l) => (
                <li key={l.id} className="border-b border-line last:border-0">
                  <Link href={`/leads/${l.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-muted/50">
                    <Flame className="size-4 text-red-500" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{l.company.name}</div>
                      <div className="text-xs text-fg-muted">{label(l.stage)} · {l.lastContactedAt ? `contacted ${ago(l.lastContactedAt)}` : 'not contacted'}</div>
                    </div>
                    <span className="text-sm font-semibold tabular-nums">{l.totalScore}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No hot leads right now" />
          )}
        </Card>

        <Card title="Upcoming meetings" padded={false}>
          {o.upcomingMeetings.length ? (
            <ul>
              {o.upcomingMeetings.map((m) => (
                <li key={m.id} className="border-b border-line last:border-0">
                  <Link href={`/meetings/${m.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-muted/50">
                    <CalendarDays className="size-4 text-emerald-500" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{m.lead.company.name}</div>
                      <div className="text-xs text-fg-muted">{fmtWeekdayDate(m.startsAt)}, {fmtTime(m.startsAt)}–{fmtTime(m.endsAt)}</div>
                    </div>
                    {m.status === 'RESCHEDULED' && <Badge tone="blue">Moved</Badge>}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No meetings scheduled" />
          )}
        </Card>
      </div>
    </>
  );
}
