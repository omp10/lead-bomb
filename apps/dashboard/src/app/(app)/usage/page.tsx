'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Card, ErrorBox, Notice, PageHeader, Select, Spinner, Stat, Table } from '@/components/ui';
import { api, qs } from '@/lib/api';
import { ago, inr, usd } from '@/lib/format';
import { label } from '@/lib/labels';
import { useCan } from '@/lib/session';
import { Link } from '@/lib/nav';

interface Summary {
  aiMode: string;
  currency: { usdInrRate: number };
  today: { spentUsd: number; limitUsd: number; spentInr: number };
  month: { spentUsd: number; limitUsd: number; spentInr: number };
  alertAt: number;
  byModelThisMonth: { provider: string; model: string | null; calls: number; inputTokens: number; cachedTokens: number; outputTokens: number; estimatedCostUsd: number; actualCostUsd: number | null }[];
}
interface Log { id: string; provider: string; operation: string; model: string | null; inputTokens: number; cachedTokens: number; outputTokens: number; quantity: number; estimatedCostUsd: string; actualCostUsd: string | null; leadId: string | null; createdAt: string }

const PROVIDERS = ['OPENAI', 'BRAVE_SEARCH', 'GOOGLE_PLACES', 'HUNTER', 'GMAIL', 'GOOGLE_CALENDAR', 'WHATSAPP'];

export default function UsagePage() {
  const can = useCan();
  const [provider, setProvider] = useState('');
  const s = useQuery({ queryKey: ['usage', 'summary'], queryFn: () => api.get<Summary>('usage/summary') });
  const logs = useQuery({ queryKey: ['usage', 'logs', provider], queryFn: () => api.get<Log[]>(`usage/logs${qs({ provider, limit: 100 })}`) });
  if (s.isLoading) return <Spinner />;
  if (s.error) return <ErrorBox error={s.error} onRetry={() => s.refetch()} />;
  const d = s.data!;
  const pct = (b: Summary['today']) => (b.limitUsd > 0 ? Math.round((b.spentUsd / b.limitUsd) * 100) : 0);
  const tone = (b: Summary['today']) => (pct(b) >= d.alertAt * 100 ? 'red' : undefined);

  return (
    <>
      <PageHeader
        title="Usage and costs"
        description={`Every AI and paid API call is logged with its estimated cost. Rupee amounts use ₹${d.currency.usdInrRate} per dollar.`}
        actions={can('settings:manage') && <Link href="/settings#budget.global" className="text-sm text-accent hover:underline">Change limits</Link>}
      />
      {d.aiMode === 'mock' && <div className="mb-4"><Notice>AI is in mock mode: no OpenAI calls are made and nothing is charged. Set OPENAI_API_KEY to use real AI.</Notice></div>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Today" value={usd(d.today.spentUsd)} hint={`${inr(d.today.spentInr)} · ${pct(d.today)}% of ${usd(d.today.limitUsd)}`} tone={tone(d.today)} />
        <Stat label="This month" value={usd(d.month.spentUsd)} hint={`${inr(d.month.spentInr)} · ${pct(d.month)}% of ${usd(d.month.limitUsd)}`} tone={tone(d.month)} />
        <Stat label="Calls this month" value={d.byModelThisMonth.reduce((a, r) => a + r.calls, 0)} />
        <Stat label="Tokens this month" value={`${Math.round(d.byModelThisMonth.reduce((a, r) => a + r.inputTokens + r.outputTokens, 0) / 1000)}k`} hint={`${Math.round(d.byModelThisMonth.reduce((a, r) => a + r.cachedTokens, 0) / 1000)}k cached`} />
      </div>
      <Card title="This month by provider and model" className="mt-4" padded={false}>
        <Table>
          <thead><tr><th>Provider</th><th>Model</th><th>Calls</th><th className="hidden sm:table-cell">Tokens in / out</th><th>Cost</th></tr></thead>
          <tbody>
            {d.byModelThisMonth.map((r, i) => (
              <tr key={i}>
                <td>{label(r.provider)}</td>
                <td className="text-fg-muted">{r.model ?? '—'}</td>
                <td className="tabular-nums">{r.calls}</td>
                <td className="hidden tabular-nums text-fg-muted sm:table-cell">{r.inputTokens.toLocaleString()} / {r.outputTokens.toLocaleString()}</td>
                <td className="tabular-nums">{usd(r.actualCostUsd ?? r.estimatedCostUsd, 4)}{r.actualCostUsd == null && r.estimatedCostUsd > 0 ? <span className="text-xs text-fg-muted"> est.</span> : null}</td>
              </tr>
            ))}
            {!d.byModelThisMonth.length && <tr><td colSpan={5} className="text-fg-muted">No usage this month.</td></tr>}
          </tbody>
        </Table>
      </Card>
      <Card
        title="Recent calls"
        className="mt-4"
        padded={false}
        actions={<Select aria-label="Provider" className="h-8 text-xs" value={provider} onChange={(e) => setProvider(e.target.value)} options={[{ value: '', label: 'All providers' }, ...PROVIDERS.map((p) => ({ value: p, label: label(p) }))]} />}
      >
        {logs.isLoading ? <Spinner /> : logs.error ? <div className="p-4"><ErrorBox error={logs.error} /></div> : (
          <Table>
            <thead><tr><th>Operation</th><th className="hidden md:table-cell">Model</th><th className="hidden sm:table-cell">Tokens</th><th>Cost</th><th>When</th></tr></thead>
            <tbody>
              {logs.data!.map((l) => (
                <tr key={l.id}>
                  <td>
                    <div className="flex items-center gap-1.5">{l.operation.replace(' [mock]', '')}{l.operation.includes('[mock]') && <Badge tone="amber">Mock</Badge>}</div>
                    <div className="text-xs text-fg-muted">{label(l.provider)}{l.leadId && <> · <Link href={`/leads/${l.leadId}`} className="text-accent hover:underline">lead</Link></>}</div>
                  </td>
                  <td className="hidden text-fg-muted md:table-cell">{l.model ?? '—'}</td>
                  <td className="hidden tabular-nums text-fg-muted sm:table-cell">{l.inputTokens + l.outputTokens > 0 ? `${l.inputTokens} / ${l.outputTokens}` : `×${l.quantity}`}</td>
                  <td className="tabular-nums">{usd(l.actualCostUsd ?? l.estimatedCostUsd, 4)}</td>
                  <td className="whitespace-nowrap text-fg-muted">{ago(l.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
