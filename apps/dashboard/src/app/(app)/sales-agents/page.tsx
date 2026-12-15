'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Plus } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, Dialog, Empty, ErrorBox, Field, Input, LinkButton, Notice, PageHeader, Select, Spinner, Switch, useToast } from '@/components/ui';
import { NewAgentDialog } from '@/components/new-agent-dialog';
import { api, errorMessage } from '@/lib/api';
import { label, statusTone } from '@/lib/labels';
import { useCan } from '@/lib/session';
import { Link, useDesk } from '@/lib/nav';

export interface SalesAgent {
  id: string;
  key: string;
  name: string;
  description: string;
  enabledIndia: boolean;
  enabledInternational: boolean;
  targetProfile: string;
  industries: string[];
  searchQueries: string[];
  buyingSignals: string[];
  disqualifiers: string[];
  openingAngle: string;
  painPoints: string[];
  qualifyingQuestions: string[];
  objections: string[];
  tone: string | null;
  offeringSlugs: string[];
}
interface AgentRow extends SalesAgent {
  stats: { leads: number; leads7d: number; qualified: number; contacted: number; replied: number; meetings: number; hot: number };
  campaigns: { id: string; name: string; status: string; countries: string[]; cities: string[]; market: { code: string; flag: string } | null }[];
}
export interface AgentsResponse {
  agents: AgentRow[];
  offerings: { slug: string; name: string }[];
  markets: { code: string; name: string; flag: string }[];
}

function NewCampaignDialog({ agent, markets, onClose }: { agent: AgentRow | null; markets: AgentsResponse['markets']; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [picked, setCountry] = useState('');
  const country = picked || (markets[0]?.code ?? '');
  const [cities, setCities] = useState('');
  const [leads, setLeads] = useState('20');
  const [busy, setBusy] = useState(false);
  const list = cities.split(',').map((c) => c.trim()).filter(Boolean);
  const submit = async () => {
    if (!agent) return;
    setBusy(true);
    try {
      const r = await api.post<{ note: string | null }>(`sales-agents/${agent.key}/campaigns`, { country, cities: list, dailyResearchLimit: Number(leads) || 20 });
      toast(r.note ?? `${agent.name} now works ${list.join(', ')}`, r.note ? 'error' : 'ok');
      qc.invalidateQueries({ queryKey: ['sales-agents'] });
      setCities('');
      onClose();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={Boolean(agent)}
      onClose={() => !busy && onClose()}
      title={`New area for ${agent?.name ?? ''}`}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!list.length || !country} onClick={submit}>Start</Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-sm text-fg-muted">The agent searches these cities with its own playbook, during that country&apos;s business hours, within the daily limit. First emails still wait for approval.</p>
        {markets.length > 1 && (
          <Field label="Country">
            <Select value={country} onChange={(e) => setCountry(e.target.value)} options={markets.map((m) => ({ value: m.code, label: `${m.flag} ${m.name}` }))} />
          </Field>
        )}
        <Field label="Cities" hint="Comma-separated, e.g. Indore, Bhopal, Ujjain">
          <Input value={cities} onChange={(e) => setCities(e.target.value)} placeholder="Indore, Bhopal" />
        </Field>
        <Field label="New leads per day">
          <Input type="number" min={1} max={200} value={leads} onChange={(e) => setLeads(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

export default function SalesAgentsPage() {
  const [creating, setCreating] = useState(false);
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [adding, setAdding] = useState<AgentRow | null>(null);
  const q = useQuery({ queryKey: ['sales-agents'], queryFn: () => api.get<AgentsResponse>('sales-agents') });
  const canEdit = can('campaigns:manage');
  const desk = useDesk();
  const field = desk === 'india' ? 'enabledIndia' : 'enabledInternational';

  const toggle = async (a: AgentRow, field: 'enabledIndia' | 'enabledInternational', value: boolean) => {
    try {
      await api.put(`sales-agents/${a.key}`, { [field]: value });
      toast(`${a.name} ${value ? 'on' : 'off'} for ${field === 'enabledIndia' ? 'India' : 'International'}`);
      qc.invalidateQueries({ queryKey: ['sales-agents'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  return (
    <>
      <PageHeader
        title="Sales agents"
        description="One agent per product line. Each finds its own kind of business, pitches with its own angle and asks its own qualifying questions. Edit a playbook to change how it sells."
        actions={
          <div className="flex gap-2">
            {canEdit && <Button icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>New agent</Button>}
            <LinkButton href="/demos">Demos</LinkButton>
            <LinkButton href="/teach" variant="primary">Teach it</LinkButton>
          </div>
        }
      />
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data?.agents.length ? (
        <Card><Empty title="No sales agents yet" icon={<Bot className="size-8" />}>Add your products, then create an agent for each kind of customer.</Empty></Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {q.data.agents.map((a) => {
            const s = a.stats;
            return (
              <Card key={a.id}>
                <div className="space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link href={`/sales-agents/${a.key}`} className="text-base font-semibold hover:underline">{a.name}</Link>
                      <p className="mt-0.5 text-sm text-fg-muted">{a.description}</p>
                    </div>
                    <div className="flex shrink-0 flex-col gap-1.5 text-sm">
                      <label className="flex items-center justify-end gap-2">{a[field] ? 'On' : 'Off'} <Switch on={a[field]} disabled={!canEdit} onChange={(v) => toggle(a, field, v)} label={`${a.name} for ${desk === 'india' ? 'India' : 'International'}`} /></label>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center sm:grid-cols-6">
                    {([['Leads', s.leads], ['This week', s.leads7d], ['Qualified', s.qualified], ['Contacted', s.contacted], ['Replied', s.replied], ['Meetings', s.meetings]] as const).map(([k, v]) => (
                      <div key={k} className="rounded-md bg-muted px-2 py-1.5">
                        <div className="text-lg font-semibold tabular-nums">{v}</div>
                        <div className="text-[11px] text-fg-muted">{k}</div>
                      </div>
                    ))}
                  </div>
                  <p className="text-sm"><span className="text-fg-muted">Opens with: </span>{a.openingAngle}</p>
                  <div className="space-y-1">
                    <div className="text-xs font-medium text-fg-muted">Working in</div>
                    {a.campaigns.length ? (
                      <div className="flex flex-wrap gap-1.5">
                        {a.campaigns.map((c) => (
                          <Link key={c.id} href={`/campaigns/${c.id}`} className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs hover:bg-muted">
                            {c.market?.flag} {c.cities.slice(0, 3).join(', ') || c.countries[0]}{c.cities.length > 3 && ` +${c.cities.length - 3} more`}
                            <Badge tone={statusTone(c.status)}>{label(c.status)}</Badge>
                          </Link>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-fg-muted">No areas yet: add a city to start finding leads.</p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2 border-t border-line pt-3">
                    <LinkButton href={`/sales-agents/${a.key}`} size="sm">{canEdit ? 'Edit playbook' : 'View playbook'}</LinkButton>
                    {canEdit && <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setAdding(a)}>Add area</Button>}
                    {s.hot > 0 && <LinkButton href="/leads?temperature=HOT" size="sm" variant="ghost">{s.hot} hot leads</LinkButton>}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
      <div className="mt-4">
        <Notice tone="blue">Switching an agent off here stops it finding leads {desk === 'india' ? 'in India' : 'abroad'} at once; the other panel is not affected, and conversations already going on continue. A playbook is shared by both panels.</Notice>
      </div>
      <NewAgentDialog open={creating} offerings={q.data?.offerings ?? []} onClose={() => setCreating(false)} />
      <NewCampaignDialog agent={adding} markets={(q.data?.markets ?? []).filter((m) => (m.code === 'IN') === (desk === 'india'))} onClose={() => setAdding(null)} />
    </>
  );
}
