'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Card, ErrorBox, Input, Notice, Spinner, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useDesk } from '@/lib/nav';

type Switch = { enabled: boolean; dailyNewLeads: number; dailyFirstEmails: number };
interface MarketRow {
  code: string;
  name: string;
  flag: string;
  region: string;
  timezone: string;
  workDays: number[];
  currency: string;
  businessEmailOnly: boolean;
  tier: string;
  note: string;
  switch: Switch;
  stats: { total: number; today: number; firstEmailsToday: number };
}
interface Overview { tiers: { tier: string; label: string; hint: string }[]; markets: MarketRow[] }

const DAY = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const workWeek = (d: number[]) => `${DAY[d[0]!]}–${DAY[d[d.length - 1]!]}`;
const TIER_TONE: Record<string, 'green' | 'blue' | 'violet' | 'gray' | 'amber'> = { home: 'gray', start: 'green', next: 'blue', later: 'violet', low: 'gray', avoid: 'amber' };

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={clsx('relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors', on ? 'bg-emerald-500' : 'bg-muted ring-1 ring-line')}
    >
      <span className={clsx('inline-block size-5 rounded-full bg-white shadow transition-transform', on ? 'translate-x-5' : 'translate-x-0.5')} />
    </button>
  );
}

export default function MarketsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const now = useClock();
  const desk = useDesk();
  const q = useQuery({ queryKey: ['settings', 'markets'], queryFn: () => api.get<Overview>('settings/markets/overview') });
  const [draft, setDraft] = useState<Record<string, Switch>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (q.data) setDraft(Object.fromEntries(q.data.markets.map((m) => [m.code, m.switch])));
  }, [q.data]);

  const dirty = useMemo(() => q.data?.markets.some((m) => JSON.stringify(m.switch) !== JSON.stringify(draft[m.code])) ?? false, [q.data, draft]);

  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const data = q.data!;
  const set = (code: string, patch: Partial<Switch>) => setDraft((d) => ({ ...d, [code]: { ...d[code]!, ...patch } }));
  const onCount = Object.entries(draft).filter(([code, s]) => s.enabled && (code === 'IN') === (desk === 'india')).length;

  const save = async () => {
    setBusy(true);
    try {
      await api.put('settings/markets.config', { markets: draft });
      toast('Markets saved: changes apply within a minute');
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['leads', 'international'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 pb-20">
      <div>
        <h1 className="text-lg font-semibold">Markets</h1>
        <p className="text-sm text-fg-muted">
          Switch countries on or off. A country that is off gets no lead discovery and no first emails, even if a campaign targets it. Emails already queued wait until it is back on.
          Replies to people already talking to you always go out.
        </p>
      </div>
      <Notice tone="blue">
        <span className="text-sm">
          <b>{onCount}</b> {onCount === 1 ? 'country is' : 'countries are'} on. Daily caps count all campaigns together. First emails go out in the prospect&apos;s own business hours and work week.
          Countries marked <i>business email only</i> never get cold email to personal Gmail or Outlook addresses.
        </span>
      </Notice>

      {data.tiers.map((t) => {
        const rows = data.markets.filter((m) => m.tier === t.tier && (m.code === 'IN') === (desk === 'india'));
        if (!rows.length) return null;
        return (
          <Card key={t.tier} title={<span className="flex items-center gap-2">{t.label}<Badge tone={TIER_TONE[t.tier] ?? 'gray'}>{rows.length}</Badge></span>} padded={false}>
            <p className="border-b border-line px-4 py-2 text-xs text-fg-muted">{t.hint}</p>
            <ul className="divide-y divide-line">
              {rows.map((m) => {
                const sw = draft[m.code] ?? m.switch;
                const local = new Intl.DateTimeFormat('en-GB', { timeZone: m.timezone, hour: '2-digit', minute: '2-digit', weekday: 'short' }).format(now);
                return (
                  <li key={m.code} className={clsx('grid gap-3 px-4 py-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-center', !sw.enabled && 'opacity-80')}>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-lg leading-none" aria-hidden>{m.flag}</span>
                        <span className="font-medium">{m.name}</span>
                        {sw.enabled ? <Badge tone="green">On</Badge> : <Badge>Off</Badge>}
                        {m.businessEmailOnly && <Badge tone="blue" >Business email only</Badge>}
                      </div>
                      <div className="mt-0.5 text-xs text-fg-muted">
                        {m.region} · {m.currency} · works {workWeek(m.workDays)} · their time {local}
                        {m.stats.total > 0 && <> · <b className="text-fg">{m.stats.total}</b> leads ({m.stats.today} today, {m.stats.firstEmailsToday} first emails today)</>}
                      </div>
                      <p className="mt-1 text-xs text-fg-muted">{m.note}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="flex items-center gap-1.5 text-xs text-fg-muted">
                        Leads/day
                        <Input type="number" min={0} max={1000} value={sw.dailyNewLeads} onChange={(e) => set(m.code, { dailyNewLeads: Math.max(0, Math.min(1000, Number(e.target.value) || 0)) })} className="h-8! w-20!" aria-label={`${m.name} new leads per day`} />
                      </label>
                      <label className="flex items-center gap-1.5 text-xs text-fg-muted">
                        Emails/day
                        <Input type="number" min={0} max={500} value={sw.dailyFirstEmails} onChange={(e) => set(m.code, { dailyFirstEmails: Math.max(0, Math.min(500, Number(e.target.value) || 0)) })} className="h-8! w-20!" aria-label={`${m.name} first emails per day`} />
                      </label>
                      <Toggle on={sw.enabled} onChange={(v) => set(m.code, { enabled: v })} label={`${m.name} on or off`} />
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
        );
      })}

      {dirty && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 px-4 py-3 shadow-lg backdrop-blur lg:left-60">
          <div className="mx-auto flex max-w-5xl items-center justify-end gap-2">
            <span className="mr-auto text-sm text-fg-muted">Unsaved changes</span>
            <Button onClick={() => q.data && setDraft(Object.fromEntries(q.data.markets.map((m) => [m.code, m.switch])))} disabled={busy}>Discard</Button>
            <Button variant="primary" loading={busy} onClick={save}>Save markets</Button>
          </div>
        </div>
      )}
    </div>
  );
}
