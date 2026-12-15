'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button, Card, Checkbox, Field, Input, useToast } from './ui';
import { api, errorMessage } from '@/lib/api';
import { ago } from '@/lib/format';

const TYPES = [
  ['lead.created', 'New lead'],
  ['lead.ultra_hot', 'Lead wants to buy'],
  ['meeting.booked', 'Meeting booked'],
  ['deal.won', 'Deal won'],
] as const;

interface Events {
  config: { url: string | null; types: string[] };
  waiting: number;
  sent: number;
  failed: number;
  lastSent: { type: string; sentAt: string } | null;
  lastError: { lastError: string; createdAt: string } | null;
  signingSecret: string;
}

/** What the engine tells n8n (Google Sheets, CRM, Slack, invoices...). */
export function EventsCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['engine-events'], queryFn: () => api.get<Events>('engine-events') });
  const [url, setUrl] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState(false);
  const cfg = q.data?.config;
  useEffect(() => {
    if (!cfg) return;
    setUrl(cfg.url ?? '');
    setTypes(cfg.types);
  }, [cfg]);
  if (!q.data) return null;
  const d = q.data;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
      qc.invalidateQueries({ queryKey: ['engine-events'] });
    }
  };

  return (
    <Card title="Send events to n8n">
      <div className="space-y-3 text-sm">
        <p className="text-fg-muted">The engine posts each event to this address, so n8n can fill a Google Sheet, update a CRM or message a channel. Events include the lead’s contact details.</p>
        <Field label="n8n webhook address" hint="The Production URL of a Webhook node. Must start with https. Empty = off.">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://n8n.yourcompany.com/webhook/..." />
        </Field>
        <div className="grid gap-2 sm:grid-cols-2">
          {TYPES.map(([key, name]) => (
            <Checkbox key={key} label={name} checked={types.includes(key)} onChange={(on) => setTypes((t) => (on ? [...t, key] : t.filter((x) => x !== key)))} />
          ))}
        </div>
        {d.config.url && (
          <p className="text-fg-muted">
            {d.sent} sent{d.lastSent ? ` (last ${ago(d.lastSent.sentAt)})` : ''}, {d.waiting} waiting, {d.failed} failed in 30 days.
            {d.lastError && d.waiting + d.failed > 0 ? ` Last problem: ${d.lastError.lastError}` : ''}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" loading={busy} onClick={() => run(async () => { await api.put('settings/events.config', { url: url.trim() || null, types }); toast('Saved'); })}>Save</Button>
          <Button disabled={busy || !d.config.url} onClick={() => run(async () => { const r = await api.post<{ ok: boolean; message: string }>('engine-events/test'); toast(r.message, r.ok ? 'ok' : 'error'); })}>Send a test</Button>
          <Button variant="ghost" onClick={() => setSecret((s) => !s)}>{secret ? 'Hide' : 'Show'} signing secret</Button>
        </div>
        {secret && <p className="break-all text-xs text-fg-muted"><code>{d.signingSecret}</code><br />Optional: n8n can check the x-engine-signature header with it (HMAC-SHA256 of timestamp, a dot, and the body).</p>}
      </div>
    </Card>
  );
}
