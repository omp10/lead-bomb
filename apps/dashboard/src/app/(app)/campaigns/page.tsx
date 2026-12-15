'use client';

import { useQuery } from '@tanstack/react-query';
import { Megaphone, Plus } from 'lucide-react';
import { Badge, Card, Empty, ErrorBox, LinkButton, PageHeader, Spinner, Table } from '@/components/ui';
import { api } from '@/lib/api';
import { usd } from '@/lib/format';
import { label, statusTone } from '@/lib/labels';
import { useCan } from '@/lib/session';
import { Link } from '@/lib/nav';

interface Campaign {
  id: string;
  name: string;
  status: string;
  industries: string[];
  cities: string[];
  channels: string[];
  dailyBudgetUsd: string;
  monthlyBudgetUsd: string;
  _count: { leads: number };
  offerings: { id: string; name: string }[];
}

export default function CampaignsPage() {
  const can = useCan();
  const q = useQuery({ queryKey: ['campaigns'], queryFn: () => api.get<Campaign[]>('campaigns') });
  return (
    <>
      <PageHeader
        title="Campaigns"
        description="Who to look for, what to offer, and how much to spend. Discovery runs only for active campaigns."
        actions={can('campaigns:manage') && <LinkButton href="/campaigns/new" variant="primary" icon={<Plus className="size-4" />}>New campaign</LinkButton>}
      />
      <Card padded={false}>
        {q.isLoading ? (
          <Spinner />
        ) : q.error ? (
          <div className="p-4"><ErrorBox error={q.error} onRetry={() => q.refetch()} /></div>
        ) : !q.data?.length ? (
          <Empty title="No campaigns yet" icon={<Megaphone className="size-8" />}>Create one to start finding businesses that fit your products.</Empty>
        ) : (
          <Table>
            <thead><tr><th>Campaign</th><th>Status</th><th>Leads</th><th className="hidden md:table-cell">Targets</th><th className="hidden lg:table-cell">Budget</th></tr></thead>
            <tbody>
              {q.data.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link href={`/campaigns/${c.id}`} className="font-medium hover:underline">{c.name}</Link>
                    <div className="text-xs text-fg-muted">{c.offerings.map((o) => o.name).join(', ') || 'No products selected'}</div>
                  </td>
                  <td><Badge tone={statusTone(c.status)}>{label(c.status)}</Badge></td>
                  <td className="tabular-nums">{c._count.leads}</td>
                  <td className="hidden text-xs text-fg-muted md:table-cell">{[c.industries.join(', '), c.cities.slice(0, 5).join(', ') + (c.cities.length > 5 ? ` +${c.cities.length - 5} more` : '')].filter(Boolean).join(' · ') || '—'}</td>
                  <td className="hidden text-xs text-fg-muted lg:table-cell">{usd(c.dailyBudgetUsd)}/day · {usd(c.monthlyBudgetUsd)}/month</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
