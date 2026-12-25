'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, Checkbox, Field, Input, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import type { Overview, WaConfig } from './types';

type NumberKey = 'dailyTemplateLimit' | 'perMinute' | 'minDaysBetweenTemplates' | 'maxAiRepliesPerChatPerDay';

export function Limits({ o }: { o: Overview }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [c, setC] = useState<WaConfig>(o.config);
  const [busy, setBusy] = useState(false);
  const fields: [NumberKey, string, string][] = [
    ['dailyTemplateLimit', 'First messages in 24 hours', `All campaigns together. A new WhatsApp number may reach 250 people in 24 hours. Used now: ${o.templatesToday}.`],
    ['perMinute', 'Messages a minute', 'How fast a campaign sends.'],
    ['minDaysBetweenTemplates', 'Days between two campaigns', 'Nobody gets two opening messages closer together than this.'],
    ['maxAiRepliesPerChatPerDay', 'AI answers per chat in 24 hours', 'After that a person is asked to take over.'],
  ];
  const save = async () => {
    setBusy(true);
    try {
      await api.put('settings/whatsapp.config', c);
      toast('Limits saved', 'ok');
      qc.invalidateQueries({ queryKey: ['whatsapp'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Limits for both panels">
      <div className="grid gap-4 sm:grid-cols-2">
        {fields.map(([key, name, hint]) => (
          <Field key={key} label={name} hint={hint}>
            <Input type="number" min={key === 'dailyTemplateLimit' ? 0 : 1} value={c[key]} onChange={(e) => setC({ ...c, [key]: Number(e.target.value) })} />
          </Field>
        ))}
        <Field label="Pause a campaign when this many ask to stop (%)" hint="Counted once 20 messages are sent.">
          <Input type="number" min={1} max={100} value={Math.round(c.pauseAtStopRate * 100)} onChange={(e) => setC({ ...c, pauseAtStopRate: Number(e.target.value) / 100 })} />
        </Field>
      </div>
      <div className="mt-4">
        <Checkbox label="When a chat goes quiet, the AI writes once more within 24 hours" checked={c.quietChatFollowUp} onChange={(v) => setC({ ...c, quietChatFollowUp: v })} />
      </div>
      <div className="mt-4">
        <Button variant="primary" loading={busy} onClick={save}>Save</Button>
      </div>
    </Card>
  );
}
