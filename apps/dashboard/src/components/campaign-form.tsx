'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Button, Card, Checkbox, Field, Input, Textarea } from './ui';

export interface CampaignInput {
  name: string;
  description: string | null;
  offeringIds: string[];
  industries: string[];
  countries: string[];
  cities: string[];
  discoverySources: string[];
  channels: string[];
  dailyResearchLimit: number;
  dailyOutreachLimit: number;
  dailyBudgetUsd: number;
  monthlyBudgetUsd: number;
  schedule: { timezone: string; days: number[]; startHour: number; endHour: number; runsPerDay: number };
  requireApprovalFirstOutreach: boolean;
  requireApprovalFollowUps: boolean;
}

export const DEFAULT_CAMPAIGN: CampaignInput = {
  name: '', description: null, offeringIds: [], industries: [], countries: ['India'], cities: [],
  discoverySources: ['BRAVE_SEARCH', 'GOOGLE_PLACES'], channels: ['EMAIL'],
  dailyResearchLimit: 25, dailyOutreachLimit: 10, dailyBudgetUsd: 0.5, monthlyBudgetUsd: 10,
  schedule: { timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5, 6], startHour: 9, endHour: 19, runsPerDay: 2 },
  requireApprovalFirstOutreach: true, requireApprovalFollowUps: false,
};

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SOURCES = [
  { value: 'BRAVE_SEARCH', label: 'Web search (Brave)' },
  { value: 'GOOGLE_PLACES', label: 'Google Places (business listings)' },
  { value: 'INSTAGRAM', label: 'Instagram business profiles (official API; needs web search)' },
];
const CHANNELS = [
  { value: 'EMAIL', label: 'Email' },
  { value: 'WHATSAPP', label: 'WhatsApp (only with consent or when they message first)' },
];
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
const toggle = <T,>(arr: T[], v: T, on: boolean) => (on ? [...new Set([...arr, v])] : arr.filter((x) => x !== v));

export function CampaignForm({ initial, submitLabel, onSubmit }: { initial: CampaignInput; submitLabel: string; onSubmit: (v: CampaignInput) => Promise<void> }) {
  const [v, setV] = useState(initial);
  const [text, setText] = useState({ industries: initial.industries.join(', '), countries: initial.countries.join(', '), cities: initial.cities.join(', ') });
  const [busy, setBusy] = useState(false);
  const offerings = useQuery({ queryKey: ['offerings'], queryFn: () => api.get<{ id: string; name: string; isActive: boolean }[]>('offerings') });
  const set = <K extends keyof CampaignInput>(k: K, val: CampaignInput[K]) => setV((x) => ({ ...x, [k]: val }));
  const num = (k: 'dailyResearchLimit' | 'dailyOutreachLimit' | 'dailyBudgetUsd' | 'monthlyBudgetUsd') => (e: React.ChangeEvent<HTMLInputElement>) => set(k, Number(e.target.value));
  const sched = (k: keyof CampaignInput['schedule'], val: number | string | number[]) => set('schedule', { ...v.schedule, [k]: val });

  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await onSubmit({ ...v, industries: list(text.industries), countries: list(text.countries), cities: list(text.cities), description: v.description?.trim() || null });
        } finally {
          setBusy(false);
        }
      }}
    >
      <Card title="Basics">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name *"><Input value={v.name} onChange={(e) => set('name', e.target.value)} required maxLength={120} /></Field>
          <Field label="Industries" hint="Comma separated, e.g. restaurant, pharmacy"><Input value={text.industries} onChange={(e) => setText({ ...text, industries: e.target.value })} /></Field>
          <Field label="Countries"><Input value={text.countries} onChange={(e) => setText({ ...text, countries: e.target.value })} /></Field>
          <Field label="Cities"><Input value={text.cities} onChange={(e) => setText({ ...text, cities: e.target.value })} /></Field>
          <Field label="Description" className="sm:col-span-2"><Textarea value={v.description ?? ''} onChange={(e) => set('description', e.target.value)} rows={2} maxLength={2000} /></Field>
        </div>
      </Card>
      <Card title="What to sell">
        {offerings.data?.length ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {offerings.data.filter((o) => o.isActive || v.offeringIds.includes(o.id)).map((o) => (
              <Checkbox key={o.id} label={o.name} checked={v.offeringIds.includes(o.id)} onChange={(on) => set('offeringIds', toggle(v.offeringIds, o.id, on))} />
            ))}
          </div>
        ) : (
          <div className="text-sm text-fg-muted">Add products or services in the Catalogue first.</div>
        )}
      </Card>
      <Card title="Discovery and channels">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <div className="text-xs font-medium">Find businesses with</div>
            {SOURCES.map((s) => <Checkbox key={s.value} label={s.label} checked={v.discoverySources.includes(s.value)} onChange={(on) => set('discoverySources', toggle(v.discoverySources, s.value, on))} />)}
          </div>
          <div className="space-y-2">
            <div className="text-xs font-medium">Contact them by</div>
            {CHANNELS.map((s) => <Checkbox key={s.value} label={s.label} checked={v.channels.includes(s.value)} onChange={(on) => set('channels', toggle(v.channels, s.value, on))} />)}
          </div>
        </div>
      </Card>
      <Card title="Limits and budget">
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Research per day"><Input type="number" min={0} max={500} value={v.dailyResearchLimit} onChange={num('dailyResearchLimit')} /></Field>
          <Field label="First emails per day"><Input type="number" min={0} max={200} value={v.dailyOutreachLimit} onChange={num('dailyOutreachLimit')} /></Field>
          <Field label="Daily budget (USD)"><Input type="number" min={0} max={100} step="0.01" value={v.dailyBudgetUsd} onChange={num('dailyBudgetUsd')} /></Field>
          <Field label="Monthly budget (USD)"><Input type="number" min={0} max={1000} step="0.5" value={v.monthlyBudgetUsd} onChange={num('monthlyBudgetUsd')} /></Field>
        </div>
        <div className="mt-2 text-xs text-fg-muted">The global AI budget in Settings still applies; whichever limit is reached first stops the work.</div>
      </Card>
      <Card title="Schedule">
        <div className="flex flex-wrap gap-3">
          {DAYS.map((d, i) => <Checkbox key={d} label={d} checked={v.schedule.days.includes(i + 1)} onChange={(on) => sched('days', toggle(v.schedule.days, i + 1, on).sort())} />)}
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-4">
          <Field label="From hour"><Input type="number" min={0} max={23} value={v.schedule.startHour} onChange={(e) => sched('startHour', Number(e.target.value))} /></Field>
          <Field label="To hour"><Input type="number" min={1} max={24} value={v.schedule.endHour} onChange={(e) => sched('endHour', Number(e.target.value))} /></Field>
          <Field label="Discovery runs per day"><Input type="number" min={1} max={12} value={v.schedule.runsPerDay} onChange={(e) => sched('runsPerDay', Number(e.target.value))} /></Field>
          <Field label="Time zone"><Input value={v.schedule.timezone} onChange={(e) => sched('timezone', e.target.value)} /></Field>
        </div>
      </Card>
      <Card title="Approvals">
        <div className="space-y-2">
          <Checkbox label="A person approves every first email (recommended)" checked={v.requireApprovalFirstOutreach} onChange={(on) => set('requireApprovalFirstOutreach', on)} />
          <Checkbox label="A person approves every follow-up" checked={v.requireApprovalFollowUps} onChange={(on) => set('requireApprovalFollowUps', on)} />
        </div>
      </Card>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" loading={busy} disabled={!v.name.trim()}>{submitLabel}</Button>
      </div>
    </form>
  );
}
