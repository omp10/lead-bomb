'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, Checkbox, Dialog, Field, Input, Notice, Textarea, useToast } from './ui';
import { api, errorMessage } from '@/lib/api';

/** Creates a sales agent from a few answers; with live AI the rest of its playbook is drafted. */
export function NewAgentDialog({ open, offerings, onClose }: { open: boolean; offerings: { slug: string; name: string }[]; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const router = useRouter();
  const [f, setF] = useState({ name: '', targetProfile: '', industries: '', openingAngle: '' });
  const [slugs, setSlugs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const industries = f.industries.split(',').map((x) => x.trim()).filter(Boolean);
  const ready = f.name.trim().length > 1 && f.targetProfile.trim().length > 9 && f.openingAngle.trim().length > 9 && industries.length > 0;

  const submit = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ key: string; drafted: boolean }>('sales-agents', { ...f, industries, offeringSlugs: slugs });
      toast(r.drafted ? 'Agent created. Check the playbook the AI drafted.' : 'Agent created. Fill in the rest of its playbook.', 'ok');
      qc.invalidateQueries({ queryKey: ['sales-agents'] });
      router.push(`/sales-agents/${r.key}`);
    } catch (e) {
      toast(errorMessage(e), 'error');
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => !busy && onClose()}
      title="New sales agent"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!ready} onClick={submit}>
            Create
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-sm text-fg-muted">When the AI is live, it also drafts searches, buying signals and questions for you to check. The agent does nothing until you add an area.</p>
        <Field label="Name">
          <Input value={f.name} maxLength={60} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Hotels agent" />
        </Field>
        <Field label="Who does it sell to?">
          <Textarea rows={2} value={f.targetProfile} onChange={(e) => setF({ ...f, targetProfile: e.target.value })} placeholder="Independent hotels with 20 to 100 rooms and an owner who decides" />
        </Field>
        <Field label="Business types to search" hint="Comma-separated, as Google Maps names them">
          <Input value={f.industries} onChange={(e) => setF({ ...f, industries: e.target.value })} placeholder="hotel, resort, guest house" />
        </Field>
        <Field label="Why should they care?" hint="The angle its first message opens with">
          <Textarea rows={2} value={f.openingAngle} onChange={(e) => setF({ ...f, openingAngle: e.target.value })} />
        </Field>
        {offerings.length > 0 ? (
          <div className="space-y-1">
            <div className="text-sm font-medium">What it sells</div>
            <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
              {offerings.map((o) => (
                <Checkbox key={o.slug} label={o.name} checked={slugs.includes(o.slug)} onChange={(v) => setSlugs(v ? [...slugs, o.slug].slice(0, 10) : slugs.filter((x) => x !== o.slug))} />
              ))}
            </div>
          </div>
        ) : (
          <Notice tone="amber">Add your products first (Products and services), so the agent knows what it sells.</Notice>
        )}
      </div>
    </Dialog>
  );
}
