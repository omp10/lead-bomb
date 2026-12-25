'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, Dialog, Switch, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { Link, useDesk } from '@/lib/nav';
import { useCan } from '@/lib/session';
import type { Campaign, Overview, Template } from './types';

/** One switch on the Leads pages: everyone who agrees to WhatsApp gets the opening message without a click. */
export function AutoWhatsAppCard() {
  const desk = useDesk();
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const enabled = can('campaigns:read');
  const overview = useQuery({ queryKey: ['whatsapp', 'overview', desk], queryFn: () => api.get<Overview>('whatsapp/overview'), refetchInterval: 30_000, enabled });
  const campaigns = useQuery({ queryKey: ['whatsapp', 'campaigns', desk], queryFn: () => api.get<Campaign[]>('whatsapp/campaigns'), refetchInterval: 15_000, enabled });
  const templates = useQuery({ queryKey: ['whatsapp', 'templates'], queryFn: () => api.get<Template[]>('whatsapp/templates'), enabled });
  if (!overview.data || !campaigns.data || !templates.data) return null;

  const auto = campaigns.data.filter((c) => c.autoEnroll && !c.agentKey && c.status !== 'DONE');
  const c = auto.find((x) => x.status === 'ACTIVE') ?? auto[0];
  const on = c?.status === 'ACTIVE';
  const opening = overview.data.opening;
  const template = templates.data.find((t) => t.name === opening?.name && t.language === opening.language && t.status === 'APPROVED');
  const text = c?.template.body ?? template?.body;
  const r = c?.results;

  const turn = async (next: boolean) => {
    setBusy(true);
    try {
      if (!next) await api.post(`whatsapp/campaigns/${c!.id}/pause`, {});
      else {
        const id = c?.id ?? (await api.post<{ id: string }>('whatsapp/campaigns', { name: 'Automatic: everyone who agreed', templateId: template!.id, variables: opening!.variables, autoEnroll: true, dailyLimit: 50 })).id;
        await api.post(`whatsapp/campaigns/${id}/start`, {});
      }
      toast(next ? 'People who agree now get a WhatsApp message automatically' : 'Automatic WhatsApp messages are off', 'ok');
      setAsking(false);
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      qc.invalidateQueries({ queryKey: ['whatsapp'] });
      setBusy(false);
    }
  };

  return (
    <Card className="mb-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm font-medium">Message leads on WhatsApp automatically</div>
          <p className="mt-0.5 text-xs text-fg-muted">
            {on
              ? 'On. Every lead who agreed gets the first message in sending hours, and the AI answers their reply.'
              : (c?.pausedReason ?? 'Off. Nobody gets a first message by itself.')}
          </p>
          <p className="mt-1 text-xs text-fg-muted">
            {overview.data.optedIn} agreed · {r?.sent ?? 0} messaged · {r?.replied ?? 0} replied · {r?.hot ?? 0} hot.{' '}
            <Link href="/calls" className="font-medium underline">Get more people to agree: call list</Link>
          </p>
          {!c && !template && <p className="mt-1 text-xs text-fg-muted">Choose an approved opening message first: <Link href="/whatsapp" className="underline">WhatsApp → Templates</Link>.</p>}
        </div>
        <Switch on={on} disabled={busy || !can('campaigns:manage') || !can('approvals:decide') || (!c && !template)} label="Message leads on WhatsApp automatically" onChange={(next) => (next ? setAsking(true) : void turn(false))} />
      </div>
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Message everyone who agreed?"
        footer={
          <>
            <Button onClick={() => setAsking(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => void turn(true)}>Turn on</Button>
          </>
        }
      >
        {text && <p className="mb-3 whitespace-pre-line rounded-md border border-border p-3 text-sm">{text}</p>}
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          <li>Only people with a recorded yes: on a call, on your enquiry form, or added under WhatsApp → People. Now: {overview.data.optedIn}.</li>
          <li>In sending hours, at most {c?.dailyLimit ?? 50} a day, once per person.</li>
          <li>It pauses itself when too many people ask to stop.</li>
        </ul>
      </Dialog>
    </Card>
  );
}
