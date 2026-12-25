'use client';

import { useQueryClient } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { Button, Checkbox, Dialog, Notice, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

export interface AgreedLead {
  id: string;
  name: string;
  phone: string;
}

/** Most people started in one go. A new WhatsApp number is watched closely by Meta. */
export const MAX_TOGETHER = 50;

/** Records the yes of everyone ticked on the call list and starts their chats, one after the other. */
export function AgreedTogether({ leads, onDone, onClear }: { leads: AgreedLead[]; onDone: (startedIds: string[]) => void; onClear: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [sure, setSure] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [failed, setFailed] = useState<{ name: string; why: string }[]>([]);
  const busy = progress !== null;

  const close = () => {
    if (busy) return;
    setOpen(false);
    setSure(false);
    setFailed([]);
  };
  const start = async () => {
    const saved: string[] = [];
    const problems: { name: string; why: string }[] = [];
    let started = 0;
    setFailed([]);
    for (const [i, l] of leads.entries()) {
      setProgress(i + 1);
      try {
        const r = await api.post<{ whatsappStarted: boolean; reason?: string }>(`calls/${l.id}/outcome`, { outcome: 'whatsapp_yes', phone: l.phone });
        saved.push(l.id);
        if (r.whatsappStarted) started++;
        else problems.push({ name: l.name, why: r.reason ?? 'Consent saved, but no message was sent' });
      } catch (e) {
        problems.push({ name: l.name, why: errorMessage(e) });
      }
    }
    setProgress(null);
    setSure(false);
    setFailed(problems);
    onDone(saved);
    void qc.invalidateQueries({ queryKey: ['calls'] });
    toast(`WhatsApp started for ${started} of ${leads.length}`, problems.length ? 'error' : 'ok');
    if (!problems.length) setOpen(false);
  };

  if (!leads.length && !open) return null;
  return (
    <>
      <div className="sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-3 shadow-lg">
        <span className="text-sm"><b>{leads.length}</b> ticked{leads.length >= MAX_TOGETHER && ` (the most in one go is ${MAX_TOGETHER})`}</span>
        <div className="flex gap-2">
          <Button size="sm" onClick={onClear} disabled={busy}>Clear</Button>
          <Button size="sm" variant="primary" icon={<MessageCircle className="size-4" />} onClick={() => setOpen(true)} disabled={!leads.length}>All ticked agreed: send WhatsApp</Button>
        </div>
      </div>
      <Dialog
        open={open}
        onClose={close}
        title={leads.length ? `Send WhatsApp to ${leads.length} ${leads.length === 1 ? 'person' : 'people'}` : 'Some were not started'}
        footer={
          <>
            <Button onClick={close} disabled={busy}>{failed.length ? 'Close' : 'Cancel'}</Button>
            {leads.length > 0 && <Button variant="primary" loading={busy} disabled={!sure} onClick={start}>{busy ? `Starting ${progress} of ${leads.length}` : 'Record consent and send'}</Button>}
          </>
        }
      >
        <div className="space-y-3">
          {failed.length > 0 && (
            <Notice tone="red">
              <ul className="space-y-1 text-sm">{failed.map((f, i) => <li key={i}><b>{f.name}</b>: {f.why}</li>)}</ul>
            </Notice>
          )}
          {leads.length > 0 && (
            <>
              <Notice tone="blue"><span className="text-sm">The approved opening message goes out straight away. When they reply, the AI answers. Your name and today’s date are saved as proof that each of them agreed.</span></Notice>
              <ul className="max-h-56 space-y-1 overflow-y-auto text-sm">
                {leads.map((l) => <li key={l.id} className="flex justify-between gap-3"><span className="truncate">{l.name}</span><span className="shrink-0 text-fg-muted">{l.phone}</span></li>)}
              </ul>
              <Checkbox checked={sure} onChange={setSure} disabled={busy} label="We spoke to each of these people and they said yes to WhatsApp messages from us" />
            </>
          )}
        </div>
      </Dialog>
    </>
  );
}
