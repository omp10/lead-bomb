'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, Dialog, Switch, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { useDesk } from '@/lib/nav';
import { useCan } from '@/lib/session';

export interface AutoSend { on: boolean; emailConnected: boolean; waiting: number; sentToday: number; maxEmailsPerDay: number }

/** One switch per panel: new first emails to qualified leads go out without a person approving each one. */
export function AutoSendCard() {
  const desk = useDesk();
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: ['auto-send', desk], queryFn: () => api.get<AutoSend>('settings/auto-send'), enabled: can('approvals:decide') });
  if (!q.data) return null;
  const s = q.data;
  const panel = desk === 'international' ? 'International' : 'India';

  const save = async (on: boolean) => {
    setBusy(true);
    try {
      qc.setQueryData(['auto-send', desk], await api.put<AutoSend>('settings/auto-send', { on }));
      toast(on ? `${panel}: new first emails are sent automatically` : `${panel}: every first email waits for approval`, 'ok');
      setAsking(false);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mb-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm font-medium">Send first emails automatically ({panel})</div>
          <p className="mt-0.5 text-xs text-fg-muted">
            {s.on
              ? `On. New emails to qualified leads go out by themselves, at most ${s.maxEmailsPerDay} a day. Sent today: ${s.sentToday}.`
              : 'Off. Every first email waits here until a person approves it.'}
            {!s.emailConnected && ' Email is not connected, so nothing can be sent yet.'}
          </p>
        </div>
        <Switch on={s.on} disabled={busy || !can('settings:manage')} label={`Send first emails automatically, ${panel}`} onChange={(on) => (on ? setAsking(true) : void save(false))} />
      </div>
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Send first emails without approval?"
        footer={
          <>
            <Button onClick={() => setAsking(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => void save(true)}>Turn on</Button>
          </>
        }
      >
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          <li>New emails from the {panel} agents go to real businesses without anyone reading them first.</li>
          <li>Only qualified leads, in sending hours, and at most {s.maxEmailsPerDay} a day.</li>
          <li>An email that breaks a writing rule, such as naming a price, still waits for a person.</li>
          <li>The {s.waiting} already waiting stay here until you approve them.</li>
          <li>Turn it off any time. Emails that have not gone out yet come back here.</li>
        </ul>
      </Dialog>
    </Card>
  );
}
