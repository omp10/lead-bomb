'use client';

import { useQuery } from '@tanstack/react-query';
import { Globe2, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Badge, Card, Empty, ErrorBox, LinkButton, Notice, PageHeader, Spinner, Stat, Table } from '@/components/ui';
import { api, qs } from '@/lib/api';
import { ago } from '@/lib/format';
import { label, stageTone, tempTone } from '@/lib/labels';
import { useCan } from '@/lib/session';
import { LeadsTabs } from '@/components/leads-tabs';

type Funnel = { total: number; qualified: number; contacted: number; replied: number; meetings: number; won: number };
interface CountryRow extends Funnel { code: string; name: string; flag: string; region: string; currency: string }
interface Summary {
  totals: Funnel;
  countries: CountryRow[];
  campaigns: { id: string; name: string; status: string; countries: string[]; cities: string[]; _count: { leads: number } }[];
}
interface LeadRow {
  id: string;
  stage: string;
  temperature: string;
  totalScore: number | null;
  discoveredAt: string;
  company: { name: string; domain: string | null; city: string | null; industry: string | null; country: string | null };
  campaign: { name: string } | null;
  market: { code: string; name: string; flag: string; timezone: string } | null;
}

/** The prospect's local time, e.g. "14:05 Mon", refreshed every minute. */
function LocalTime({ timezone }: { timezone: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);
  return <span className="tabular-nums">{new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', weekday: 'short' }).format(now)}</span>;
}

const STATUS_TONE: Record<string, 'green' | 'amber' | 'gray' | 'blue'> = { ACTIVE: 'green', PAUSED: 'amber', DRAFT: 'gray', COMPLETED: 'blue' };

export default function InternationalPage() {
  const can = useCan();
  const router = useRouter();
  const summary = useQuery({ queryKey: ['leads', 'international'], queryFn: () => api.get<Summary>('leads/international') });
  const recent = useQuery({
    queryKey: ['leads', { market: 'international', sort: 'newest' }],
    queryFn: () => api.get<{ total: number; items: LeadRow[] }>(`leads${qs({ market: 'international', pageSize: 15 })}`),
  });

  if (summary.isLoading) return <Spinner />;
  if (summary.error) return <ErrorBox error={summary.error} onRetry={() => summary.refetch()} />;
  const s = summary.data!;
  const t = s.totals;

  return (
    <>
      <LeadsTabs />
      <PageHeader
        title="International"
        description="Leads outside India, by country. Cold emails go out in each prospect's own business hours and work week."
        actions={can('campaigns:manage') && <LinkButton href="/campaigns/new" variant="primary" icon={<Plus className="size-4" />}>New campaign</LinkButton>}
      />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="International leads" value={t.total} hint={`${s.countries.length} ${s.countries.length === 1 ? 'country' : 'countries'}`} href="/leads?market=international" />
        <Stat label="Qualified" value={t.qualified} tone={t.qualified ? 'violet' : undefined} href="/leads?market=international&stage=QUALIFIED" />
        <Stat label="Contacted" value={t.contacted} href="/leads?market=international&stage=CONTACTED" />
        <Stat label="Replied" value={t.replied} tone={t.replied ? 'amber' : undefined} href="/leads?market=international&stage=ENGAGED" />
        <Stat label="Meetings" value={t.meetings} tone={t.meetings ? 'green' : undefined} href="/leads?market=international&stage=MEETING_BOOKED" />
        <Stat label="Won" value={t.won} tone={t.won ? 'green' : undefined} href="/leads?market=international&stage=CONVERTED" />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card title="By country" padded={false} className="xl:col-span-2">
          {!s.countries.length ? (
            <Empty title="No international leads yet" icon={<Globe2 className="size-8" />}>
              Create a campaign that targets another country, such as the United Arab Emirates. Its leads appear here.
            </Empty>
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Country</th>
                  <th className="text-right">Leads</th>
                  <th className="text-right">Qualified</th>
                  <th className="hidden text-right sm:table-cell">Contacted</th>
                  <th className="hidden text-right sm:table-cell">Replied</th>
                  <th className="text-right">Meetings</th>
                  <th className="hidden text-right md:table-cell">Won</th>
                </tr>
              </thead>
              <tbody>
                {s.countries.map((c) => {
                  const href = /^[A-Z]{2}$/.test(c.code) ? `/leads?country=${c.code}` : '/leads?market=international';
                  return (
                    <tr key={c.code} className="cursor-pointer" onClick={() => router.push(href)}>
                      <td>
                        <Link href={href} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>
                          <span className="mr-1.5" aria-hidden>{c.flag}</span>{c.name}
                        </Link>
                        <div className="text-xs text-fg-muted">{c.region} · {c.currency}</div>
                      </td>
                      <td className="text-right font-semibold tabular-nums">{c.total}</td>
                      <td className="text-right tabular-nums">{c.qualified}</td>
                      <td className="hidden text-right tabular-nums sm:table-cell">{c.contacted}</td>
                      <td className="hidden text-right tabular-nums sm:table-cell">{c.replied}</td>
                      <td className="text-right tabular-nums">{c.meetings}</td>
                      <td className="hidden text-right tabular-nums md:table-cell">{c.won}</td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Card>

        <Card title="International campaigns" actions={<Link href="/campaigns" className="text-xs text-accent hover:underline">All campaigns</Link>}>
          {!s.campaigns.length ? (
            <p className="text-sm text-fg-muted">None yet. A campaign counts as international when one of its countries is outside India.</p>
          ) : (
            <ul className="space-y-2">
              {s.campaigns.map((c) => (
                <li key={c.id}>
                  <Link href={`/campaigns/${c.id}`} className="block rounded-md border border-line p-2.5 hover:bg-muted">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-sm font-medium">{c.name}</span>
                      <Badge tone={STATUS_TONE[c.status] ?? 'gray'}>{label(c.status)}</Badge>
                    </div>
                    <div className="mt-0.5 text-xs text-fg-muted">
                      {[c.cities.slice(0, 4).join(', '), c.countries.join(', ')].filter(Boolean).join(' · ')} · {c._count.leads} lead{c._count.leads === 1 ? '' : 's'}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card title="Latest international leads" padded={false} className="mt-4" actions={<Link href="/leads?market=international" className="text-xs text-accent hover:underline">See all</Link>}>
        {recent.isLoading ? (
          <Spinner />
        ) : recent.error ? (
          <div className="p-4"><ErrorBox error={recent.error} onRetry={() => recent.refetch()} /></div>
        ) : !recent.data?.items.length ? (
          <div className="p-4 text-sm text-fg-muted">Nothing yet.</div>
        ) : (
          <Table>
            <thead>
              <tr><th>Company</th><th>Stage</th><th>Score</th><th className="hidden md:table-cell">Their time</th><th className="hidden sm:table-cell">Found</th></tr>
            </thead>
            <tbody>
              {recent.data.items.map((l) => (
                <tr key={l.id} className="cursor-pointer" onClick={() => router.push(`/leads/${l.id}`)}>
                  <td>
                    <Link href={`/leads/${l.id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>
                      {l.market && <span className="mr-1.5" title={l.market.name}>{l.market.flag}</span>}
                      {l.company.name}
                    </Link>
                    <div className="text-xs text-fg-muted">{[l.company.city, l.company.country, l.company.industry].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td><Badge tone={stageTone(l.stage)}>{label(l.stage)}</Badge></td>
                  <td>
                    <div className="flex items-center gap-2">
                      <span className="w-7 font-semibold tabular-nums">{l.totalScore ?? '—'}</span>
                      <Badge tone={tempTone(l.temperature)}>{label(l.temperature)}</Badge>
                    </div>
                  </td>
                  <td className="hidden text-fg-muted md:table-cell">{l.market ? <LocalTime timezone={l.market.timezone} /> : '—'}</td>
                  <td className="hidden whitespace-nowrap text-fg-muted sm:table-cell">{ago(l.discoveredAt)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <div className="mt-4">
      <Notice tone="blue">
        <div className="text-sm">
          <b>How international outreach differs:</b> emails go out within your send hours (Settings → General) but in the prospect's time zone, on their working days (Mon–Fri in the UAE, Sun–Thu in Saudi Arabia).
          The AI writes in international English with no rupee amounts, and follows each country's email rules. In the UK, the EU, Canada, Australia and South Africa it emails business addresses only, never personal Gmail or Outlook addresses.
        </div>
      </Notice>
      </div>
    </>
  );
}
