'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Pause, Play, Radar } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { CampaignForm, type CampaignInput } from '@/components/campaign-form';
import { Badge, Button, Card, ConfirmButton, ErrorBox, PageHeader, Spinner, Table, Tabs, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { ago, usd } from '@/lib/format';
import { label, STAGES, stageTone, statusTone } from '@/lib/labels';
import { useCan } from '@/lib/session';
import type { Desk } from '@/lib/desk';
import { Link, useRightDesk } from '@/lib/nav';

interface Campaign extends Omit<CampaignInput, 'dailyBudgetUsd' | 'monthlyBudgetUsd'> {
  /** The sides of the panel this belongs to. */
  desks: Desk[];
  id: string;
  status: string;
  dailyBudgetUsd: string;
  monthlyBudgetUsd: string;
  offerings: { id: string; name: string }[];
  _count: { leads: number };
  leadsByStage: Record<string, number>;
  recentDiscoveryRuns: { id: string; status: string; task: string; output: { found?: number; created?: number; candidates?: number; skipped?: string } | null; error: string | null; costUsd: string; createdAt: string }[];
}

export default function CampaignPage() {
  const { id } = useParams<{ id: string }>();
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState<'overview' | 'settings'>('overview');
  const q = useQuery({ queryKey: ['campaigns', id], queryFn: () => api.get<Campaign>(`campaigns/${id}`) });

  const moving = useRightDesk(q.data?.desks);
  if (q.isLoading || moving) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const c = q.data!;
  const act = async (path: string, ok: string) => {
    try {
      await api.post(`campaigns/${id}/${path}`);
      toast(ok);
      qc.invalidateQueries({ queryKey: ['campaigns'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
      throw e;
    }
  };
  const manage = can('campaigns:manage');

  return (
    <>
      <PageHeader
        title={<span className="flex items-center gap-2">{c.name} <Badge tone={statusTone(c.status)}>{label(c.status)}</Badge></span>}
        description={`${c._count.leads} leads · ${usd(c.dailyBudgetUsd)}/day, ${usd(c.monthlyBudgetUsd)}/month`}
        actions={manage && (
          <>
            {c.status === 'ACTIVE' && (
              <ConfirmButton variant="primary" icon={<Radar className="size-4" />} title="Run discovery now?" body="Searches for new businesses that match this campaign, within its daily limits and budget. New leads are researched automatically." confirmLabel="Run now" onConfirm={() => act('run-discovery', 'Discovery started')}>
                Run discovery
              </ConfirmButton>
            )}
            {c.status !== 'ACTIVE' && c.status !== 'ARCHIVED' && <Button variant="primary" icon={<Play className="size-4" />} onClick={() => act('activate', 'Campaign activated').catch(() => undefined)}>Activate</Button>}
            {c.status === 'ACTIVE' && <Button icon={<Pause className="size-4" />} onClick={() => act('pause', 'Campaign paused').catch(() => undefined)}>Pause</Button>}
            {c.status !== 'ARCHIVED' && (
              <ConfirmButton icon={<Archive className="size-4" />} title="Archive this campaign?" body="Discovery stops. Its leads and conversations stay as they are." confirmLabel="Archive" onConfirm={() => act('archive', 'Campaign archived')}>
                Archive
              </ConfirmButton>
            )}
          </>
        )}
      />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'overview', label: 'Overview' }, ...(manage ? [{ value: 'settings' as const, label: 'Settings' }] : [])]} />
      {tab === 'overview' ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="Leads by stage">
            <ul className="space-y-1.5">
              {STAGES.filter((s) => c.leadsByStage[s]).map((s) => (
                <li key={s}>
                  <Link href={`/leads?campaignId=${c.id}&stage=${s}`} className="flex items-center justify-between rounded px-1 py-0.5 text-sm hover:bg-muted">
                    <Badge tone={stageTone(s)}>{label(s)}</Badge>
                    <span className="tabular-nums text-fg-muted">{c.leadsByStage[s]}</span>
                  </Link>
                </li>
              ))}
              {!Object.keys(c.leadsByStage).length && <li className="text-sm text-fg-muted">No leads yet.</li>}
            </ul>
          </Card>
          <Card title="Recent discovery runs" className="lg:col-span-2" padded={false}>
            {c.recentDiscoveryRuns.length ? (
              <Table>
                <thead><tr><th>When</th><th>Status</th><th>Result</th><th>Cost</th></tr></thead>
                <tbody>
                  {c.recentDiscoveryRuns.map((r) => (
                    <tr key={r.id}>
                      <td className="whitespace-nowrap">{ago(r.createdAt)}</td>
                      <td><Badge tone={statusTone(r.status)}>{label(r.status)}</Badge></td>
                      <td className="text-xs text-fg-muted">{r.error ?? (r.output ? Object.entries(r.output).filter(([, v]) => typeof v !== 'object').map(([k, v]) => `${label(k)}: ${v}`).join(' · ') : '—')}</td>
                      <td className="tabular-nums">{usd(r.costUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : (
              <div className="p-4 text-sm text-fg-muted">No discovery runs yet.</div>
            )}
          </Card>
        </div>
      ) : (
        <CampaignForm
          initial={{ ...c, dailyBudgetUsd: Number(c.dailyBudgetUsd), monthlyBudgetUsd: Number(c.monthlyBudgetUsd), offeringIds: c.offerings.map((o) => o.id) }}
          submitLabel="Save changes"
          onSubmit={async (v) => {
            try {
              const { name, description, offeringIds, industries, countries, cities, discoverySources, channels, dailyResearchLimit, dailyOutreachLimit, dailyBudgetUsd, monthlyBudgetUsd, schedule, requireApprovalFirstOutreach, requireApprovalFollowUps } = v;
              await api.patch(`campaigns/${id}`, { name, description, offeringIds, industries, countries, cities, discoverySources, channels, dailyResearchLimit, dailyOutreachLimit, dailyBudgetUsd, monthlyBudgetUsd, schedule, requireApprovalFirstOutreach, requireApprovalFollowUps });
              toast('Saved');
              qc.invalidateQueries({ queryKey: ['campaigns'] });
              setTab('overview');
            } catch (e) {
              toast(errorMessage(e), 'error');
            }
          }}
        />
      )}
    </>
  );
}
