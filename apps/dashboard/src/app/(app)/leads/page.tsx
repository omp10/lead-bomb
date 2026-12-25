'use client';

import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Plus, Upload } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Badge, Button, Card, Checkbox, Dialog, Empty, ErrorBox, Field, Input, Notice, PageHeader, Select, Spinner, Table, Textarea, useToast } from '@/components/ui';
import { api, errorMessage, qs } from '@/lib/api';
import { ago } from '@/lib/format';
import { label, STAGES, stageTone, TEMPERATURES, tempTone } from '@/lib/labels';
import { useCan } from '@/lib/session';
import { LeadsTabs } from '@/components/leads-tabs';
import { AutoWhatsAppCard } from '@/components/whatsapp/auto-start';
import { Link, usePathname, useRouter, useDesk } from '@/lib/nav';

interface LeadRow {
  id: string;
  stage: string;
  temperature: string;
  totalScore: number | null;
  discoverySource: string;
  discoveredAt: string;
  qualificationReason: string | null;
  aiPaused: boolean;
  company: { id: string; name: string; domain: string | null; website: string | null; industry: string | null; city: string | null; country: string | null };
  market: { code: string; name: string; flag: string } | null;
  campaign: { id: string; name: string } | null;
  assignedTo: { id: string; name: string } | null;
  _count: { evidence: number; conversations: number };
}
interface Campaign { id: string; name: string }
interface MarketSummary { countries: { code: string; name: string; flag: string; total: number }[] }

function useCampaigns(enabled: boolean) {
  return useQuery({ queryKey: ['campaigns'], queryFn: () => api.get<Campaign[]>('campaigns'), enabled });
}

function AddLeadDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const can = useCan();
  const campaigns = useCampaigns(open && can('campaigns:read'));
  const toast = useToast();
  const qc = useQueryClient();
  const router = useRouter();
  const home = useDesk() === 'india';
  const empty = { companyName: '', website: '', industry: '', city: '', country: home ? 'India' : '', phone: '', campaignId: '', contactName: '', contactTitle: '', contactEmail: '', note: '' };
  const [f, setF] = useState(empty);
  const [research, setResearch] = useState(true);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const submit = async () => {
    setBusy(true);
    try {
      const body = Object.fromEntries(Object.entries(f).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()]));
      const r = await api.post<{ leadId: string }>('leads/manual', { ...body, research });
      toast(research ? 'Lead added: research has started' : 'Lead added');
      qc.invalidateQueries({ queryKey: ['leads'] });
      setF(empty);
      onClose();
      if (r?.leadId) router.push(`/leads/${r.leadId}`);
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={() => !busy && onClose()}
      title="Add a lead"
      wide
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!f.companyName.trim() || (!home && !f.country.trim())} onClick={submit}>Add lead</Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Company name *"><Input value={f.companyName} onChange={set('companyName')} maxLength={200} /></Field>
        <Field label="Website" hint="Public sites only"><Input value={f.website} onChange={set('website')} placeholder="example.com" /></Field>
        <Field label="Industry"><Input value={f.industry} onChange={set('industry')} /></Field>
        <Field label="City"><Input value={f.city} onChange={set('city')} /></Field>
        <Field label={home ? 'Country' : 'Country *'}><Input value={f.country} onChange={set('country')} /></Field>
        <Field label="Phone"><Input value={f.phone} onChange={set('phone')} /></Field>
        <Field label="Contact name"><Input value={f.contactName} onChange={set('contactName')} /></Field>
        <Field label="Contact title"><Input value={f.contactTitle} onChange={set('contactTitle')} /></Field>
        <Field label="Contact email"><Input type="email" value={f.contactEmail} onChange={set('contactEmail')} /></Field>
        {campaigns.data && (
          <Field label="Campaign">
            <Select value={f.campaignId} onChange={set('campaignId')} options={[{ value: '', label: 'None' }, ...campaigns.data.map((c) => ({ value: c.id, label: c.name }))]} />
          </Field>
        )}
        <Field label="Note" className="sm:col-span-2"><Textarea value={f.note} onChange={set('note')} rows={2} maxLength={5000} /></Field>
      </div>
      <div className="mt-3"><Checkbox label="Research the website now (uses the research budget)" checked={research} onChange={setResearch} /></div>
    </Dialog>
  );
}

function ImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const desk = useDesk();
  const can = useCan();
  const campaigns = useCampaigns(open && can('campaigns:read'));
  const toast = useToast();
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [campaignId, setCampaignId] = useState('');
  const [research, setResearch] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ rows: number; created: number; existing: number; failed: { row: number; error: string }[] } | null>(null);
  return (
    <Dialog
      open={open}
      onClose={() => {
        if (busy) return;
        setResult(null);
        setFile(null);
        onClose();
      }}
      title="Import leads from CSV"
      footer={
        result ? (
          <Button onClick={() => { setResult(null); setFile(null); onClose(); }}>Done</Button>
        ) : (
          <>
            <Button onClick={onClose} disabled={busy}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!file}
              onClick={async () => {
                setBusy(true);
                try {
                  const fd = new FormData();
                  fd.set('file', file!);
                  if (campaignId) fd.set('campaignId', campaignId);
                  fd.set('research', String(research));
                  setResult(await api.post('leads/import', fd));
                  qc.invalidateQueries({ queryKey: ['leads'] });
                } catch (e) {
                  toast(errorMessage(e), 'error');
                } finally {
                  setBusy(false);
                }
              }}
            >
              Import
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div className="space-y-2 text-sm">
          <div>{result.rows} rows: <b>{result.created}</b> new leads, {result.existing} already known.</div>
          {result.failed.length > 0 && (
            <Notice tone="red">
              <div className="font-medium">{result.failed.length} rows skipped</div>
              <ul className="mt-1 max-h-40 overflow-y-auto text-xs">
                {result.failed.map((f) => <li key={f.row}>Row {f.row}: {f.error}</li>)}
              </ul>
            </Notice>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {desk === 'international' && <Notice tone="blue">Fill the country column: a company without a country is treated as Indian and goes to the India panel.</Notice>}
          <Field label="CSV file (max 2 MB)" hint="Columns: name (or company), website, industry, city, country, phone, contact_name, contact_title, contact_email, note">
            <input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="block w-full text-sm" />
          </Field>
          {campaigns.data && (
            <Field label="Add to campaign">
              <Select value={campaignId} onChange={(e) => setCampaignId(e.target.value)} options={[{ value: '', label: 'None' }, ...campaigns.data.map((c) => ({ value: c.id, label: c.name }))]} />
            </Field>
          )}
          <Checkbox label="Research each website (uses the research budget)" checked={research} onChange={setResearch} />
        </div>
      )}
    </Dialog>
  );
}

function LeadsInner() {
  const can = useCan();
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const filters = { q: sp.get('q') ?? '', stage: sp.get('stage') ?? '', temperature: sp.get('temperature') ?? '', campaignId: sp.get('campaignId') ?? '', country: sp.get('country') ?? '', sort: sp.get('sort') ?? 'newest', page: Number(sp.get('page') ?? 1) };
  const [search, setSearch] = useState(filters.q);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const campaigns = useCampaigns(can('campaigns:read'));
  const desk = useDesk();
  const markets = useQuery({ queryKey: ['leads', 'international'], queryFn: () => api.get<MarketSummary>('leads/international'), enabled: desk === 'international' });
  const marketOptions = [
    { value: '', label: 'All countries' },
    ...(markets.data?.countries ?? []).filter((c) => /^[A-Z]{2}$/.test(c.code)).map((c) => ({ value: c.code, label: `${c.flag} ${c.name} (${c.total})` })),
    ...(filters.country && !markets.data?.countries.some((c) => c.code === filters.country) ? [{ value: filters.country, label: filters.country }] : []),
  ];

  const update = (patch: Partial<typeof filters>) => {
    const next = { ...filters, page: 1, ...patch };
    router.replace(`${pathname}${qs({ ...next, sort: next.sort === 'newest' ? undefined : next.sort, page: next.page > 1 ? next.page : undefined })}`);
  };
  useEffect(() => {
    const t = setTimeout(() => search !== filters.q && update({ q: search }), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const q = useQuery({
    queryKey: ['leads', filters],
    queryFn: () => api.get<{ total: number; page: number; pageSize: number; items: LeadRow[] }>(`leads${qs({ ...filters, pageSize: 25 })}`),
    placeholderData: keepPreviousData,
  });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize)) : 1;

  return (
    <>
      <LeadsTabs />
      <PageHeader
        title={desk === 'india' ? 'Leads in India' : 'International leads'}
        description={q.data ? `${q.data.total} lead${q.data.total === 1 ? '' : 's'}` : undefined}
        actions={can('leads:write') && (
          <>
            <Button icon={<Upload className="size-4" />} onClick={() => setImporting(true)}>Import CSV</Button>
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add lead</Button>
          </>
        )}
      />
      <AutoWhatsAppCard />
      <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <Input placeholder="Search company or domain…" value={search} onChange={(e) => setSearch(e.target.value)} className="sm:col-span-2 lg:col-span-5" aria-label="Search" />
        <Select aria-label="Stage" value={filters.stage} onChange={(e) => update({ stage: e.target.value })} options={[{ value: '', label: 'All stages' }, ...STAGES.map((s) => ({ value: s, label: label(s) }))]} />
        <Select aria-label="Temperature" value={filters.temperature} onChange={(e) => update({ temperature: e.target.value })} options={[{ value: '', label: 'Any temperature' }, ...TEMPERATURES.map((s) => ({ value: s, label: label(s) }))]} />
        <Select aria-label="Sort" value={filters.sort} onChange={(e) => update({ sort: e.target.value })} options={[{ value: 'newest', label: 'Newest first' }, { value: 'score', label: 'Highest score' }]} />
        {desk === 'international' && <Select aria-label="Country" value={filters.country} onChange={(e) => update({ country: e.target.value })} options={marketOptions} />}
        {campaigns.data && campaigns.data.length > 0 && (
          <Select aria-label="Campaign" value={filters.campaignId} onChange={(e) => update({ campaignId: e.target.value })} options={[{ value: '', label: 'All campaigns' }, ...campaigns.data.map((c) => ({ value: c.id, label: c.name }))]} />
        )}
      </div>
      <Card padded={false}>
        {q.isLoading ? (
          <Spinner />
        ) : q.error ? (
          <div className="p-4"><ErrorBox error={q.error} onRetry={() => q.refetch()} /></div>
        ) : !q.data?.items.length ? (
          <Empty title="No leads match" icon={<Building2 className="size-8" />}>Run a campaign's discovery, import a CSV or add a lead by hand.</Empty>
        ) : (
          <Table>
            <thead>
              <tr><th>Company</th><th>Stage</th><th>Score</th><th className="hidden md:table-cell">Campaign</th><th className="hidden lg:table-cell">Owner</th><th className="hidden sm:table-cell">Found</th></tr>
            </thead>
            <tbody>
              {q.data.items.map((l) => (
                <tr key={l.id} className="cursor-pointer" onClick={() => router.push(`/leads/${l.id}`)}>
                  <td>
                    <Link href={`/leads/${l.id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{l.market && <span className="mr-1.5" title={l.market.name}>{l.market.flag}</span>}{l.company.name}</Link>
                    <div className="text-xs text-fg-muted">{[l.company.domain, l.company.city, l.market?.name, l.company.industry].filter(Boolean).join(' · ') || '—'}</div>
                  </td>
                  <td>
                    <div className="flex flex-wrap gap-1">
                      <Badge tone={stageTone(l.stage)}>{label(l.stage)}</Badge>
                      {l.aiPaused && <Badge tone="amber">AI paused</Badge>}
                    </div>
                  </td>
                  <td>
                    <div className="flex items-center gap-2">
                      <span className="w-7 font-semibold tabular-nums">{l.totalScore ?? '—'}</span>
                      <Badge tone={tempTone(l.temperature)}>{label(l.temperature)}</Badge>
                    </div>
                  </td>
                  <td className="hidden text-fg-muted md:table-cell">{l.campaign?.name ?? '—'}</td>
                  <td className="hidden text-fg-muted lg:table-cell">{l.assignedTo?.name ?? '—'}</td>
                  <td className="hidden whitespace-nowrap text-fg-muted sm:table-cell">{ago(l.discoveredAt)}<div className="text-[11px]">{label(l.discoverySource)}</div></td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {pages > 1 && (
        <div className="mt-3 flex items-center justify-end gap-2 text-sm">
          <Button size="sm" disabled={filters.page <= 1} onClick={() => update({ page: filters.page - 1 })}>Previous</Button>
          <span className="text-fg-muted">Page {filters.page} of {pages}</span>
          <Button size="sm" disabled={filters.page >= pages} onClick={() => update({ page: filters.page + 1 })}>Next</Button>
        </div>
      )}
      <AddLeadDialog open={adding} onClose={() => setAdding(false)} />
      <ImportDialog open={importing} onClose={() => setImporting(false)} />
    </>
  );
}

export default function LeadsPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <LeadsInner />
    </Suspense>
  );
}
