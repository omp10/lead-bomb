'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Plus } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, ConfirmButton, Dialog, Empty, ErrorBox, Field, Input, PageHeader, Select, Spinner, Switch, Textarea, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { DEMO_KIND_LABEL, DEMO_KINDS } from '@/lib/demos';
import { useCan } from '@/lib/session';

interface DemoAsset {
  id: string;
  kind: string;
  title: string;
  description: string;
  url: string;
  fileKey: string | null;
  fileName: string | null;
  offeringSlugs: string[];
  desk: 'ALL' | 'INDIA' | 'INTERNATIONAL';
  clientName: string | null;
  industry: string | null;
  result: string | null;
  isActive: boolean;
  sortOrder: number;
  sent: number;
  opened: number;
}
interface Offering {
  id: string;
  slug: string;
  name: string;
}

const DESKS = [
  { value: 'ALL', label: 'India and International' },
  { value: 'INDIA', label: 'India only' },
  { value: 'INTERNATIONAL', label: 'International only' },
];
const PORTFOLIO = new Set(['PORTFOLIO', 'CASE_STUDY']);

type Draft = Omit<DemoAsset, 'id' | 'sent' | 'opened'>;
const blank: Draft = { kind: 'PLAY_STORE', title: '', description: '', url: '', fileKey: null, fileName: null, offeringSlugs: [], desk: 'ALL', clientName: null, industry: null, result: null, isActive: true, sortOrder: 0 };

export default function DemosPage() {
  const can = useCan();
  const manage = can('offerings:manage');
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['demos'], queryFn: () => api.get<DemoAsset[]>('demos') });
  const offerings = useQuery({ queryKey: ['offerings'], queryFn: () => api.get<Offering[]>('offerings') });
  const [editing, setEditing] = useState<{ id: string | null; draft: Draft } | null>(null);
  const names = new Map((offerings.data ?? []).map((o) => [o.slug, o.name]));

  const toggle = async (a: DemoAsset, isActive: boolean) => {
    try {
      await api.put(`demos/${a.id}`, { isActive });
      qc.invalidateQueries({ queryKey: ['demos'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Demos and portfolio"
        description="Store links, demo videos, brochures and past work the agents may send. Each link is tracked per lead: when a prospect opens one, the lead's owner is told at once. The agents only choose from this list and never write links themselves."
        actions={manage && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing({ id: null, draft: blank })}>Add demo</Button>}
      />
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : !q.data?.length ? (
        <Card>
          <Empty title="No demos yet">Add your Play Store links, demo videos and portfolio pieces. Until then the agents offer a call instead of a demo.</Empty>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {q.data.map((a) => (
            <Card key={a.id} className={a.isActive ? '' : 'opacity-60'}>
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <Badge tone={PORTFOLIO.has(a.kind) ? 'violet' : 'blue'}>{DEMO_KIND_LABEL[a.kind] ?? a.kind}</Badge>
                    <h3 className="mt-1 font-medium">{a.title}</h3>
                  </div>
                  {manage && <Switch on={a.isActive} onChange={(v) => toggle(a, v)} label={`Agents may send ${a.title}`} />}
                </div>
                <p className="text-sm text-fg-muted">{a.description}</p>
                {(a.clientName || a.result) && (
                  <p className="text-sm">
                    {a.clientName && <span className="font-medium">{a.clientName}</span>}
                    {a.industry && <span className="text-fg-muted"> · {a.industry}</span>}
                    {a.result && <span className="block text-fg-muted">{a.result}</span>}
                  </p>
                )}
                <div className="flex flex-wrap gap-1">
                  {a.offeringSlugs.length ? a.offeringSlugs.map((s) => <Badge key={s}>{names.get(s) ?? s}</Badge>) : <Badge>All products</Badge>}
                  {(a.fileKey || /\.(pdf|mp4)(\?|$)/i.test(a.url)) && <Badge tone="green">Sent as a file on WhatsApp</Badge>}
                  {a.desk !== 'ALL' && <Badge tone="amber">{a.desk === 'INDIA' ? 'India only' : 'International only'}</Badge>}
                </div>
                <div className="flex items-center justify-between border-t border-line pt-2 text-sm">
                  <span className="text-fg-muted">
                    Sent to {a.sent} lead{a.sent === 1 ? '' : 's'} · opened by {a.opened}
                  </span>
                  <a href={a.url || `/bff/demos/${a.id}/file`} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-accent hover:underline">
                    Open <ExternalLink className="size-3" />
                  </a>
                </div>
                {manage && (
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => setEditing({ id: a.id, draft: { ...a } })}>Edit</Button>
                    <ConfirmButton
                      size="sm"
                      danger
                      title={`Remove ${a.title}?`}
                      body={a.sent ? 'It was already sent, so it is switched off instead of deleted: links that leads have keep working.' : 'It has not been sent to anyone and will be deleted.'}
                      confirmLabel="Remove"
                      onConfirm={async () => {
                        await api.del(`demos/${a.id}`);
                        qc.invalidateQueries({ queryKey: ['demos'] });
                      }}
                    >
                      Remove
                    </ConfirmButton>
                  </div>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
      {editing && (
        <DemoDialog
          id={editing.id}
          initial={editing.draft}
          offerings={offerings.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            qc.invalidateQueries({ queryKey: ['demos'] });
          }}
        />
      )}
    </div>
  );
}

function DemoDialog({ id, initial, offerings, onClose, onSaved }: { id: string | null; initial: Draft; offerings: Offering[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [d, setD] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const portfolio = PORTFOLIO.has(d.kind);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 16 * 1024 * 1024) return setError('The file is larger than 16 MB, the most WhatsApp accepts for a video. Compress it, or use a YouTube link.');
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const r = await api.post<{ fileKey: string; fileName: string }>('demos/file', fd);
      setD((x) => ({ ...x, fileKey: r.fileKey, fileName: r.fileName }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = { ...d, clientName: d.clientName || null, industry: d.industry || null, result: d.result || null };
      if (id) await api.put(`demos/${id}`, body);
      else await api.post('demos', body);
      toast(id ? 'Demo saved' : 'Demo added', 'ok');
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      wide
      onClose={() => !busy && onClose()}
      title={id ? 'Edit demo' : 'Add demo'}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={save} disabled={!d.title.trim() || (!d.url.trim() && !d.fileKey) || d.description.trim().length < 5}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Type">
          <Select value={d.kind} onChange={(e) => set('kind', e.target.value)} options={DEMO_KINDS.map((k) => ({ value: k.value, label: k.label }))} />
        </Field>
        <Field label="Who may get it">
          <Select value={d.desk} onChange={(e) => set('desk', e.target.value as Draft['desk'])} options={DESKS} />
        </Field>
        <Field label="Title" className="sm:col-span-2">
          <Input value={d.title} maxLength={120} onChange={(e) => set('title', e.target.value)} placeholder="Food ordering: customer app" />
        </Field>
        <Field label="Link" hint="A public https:// link: Play Store, App Store, YouTube, a demo site or a PDF. Leave empty if you upload a file." className="sm:col-span-2">
          <Input value={d.url} maxLength={1000} onChange={(e) => set('url', e.target.value)} placeholder="https://play.google.com/store/apps/details?id=..." />
        </Field>
        <Field label="Or upload the file" hint="MP4 video or PDF, up to 16 MB. It is sent into the WhatsApp chat itself; by email the prospect gets a link. If you also give a link above, the tracked link opens that." className="sm:col-span-2">
          <input type="file" accept="video/mp4,application/pdf" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} className="block w-full text-sm" />
        </Field>
        {d.fileKey && (
          <p className="flex items-center gap-3 text-sm sm:col-span-2">
            <span>File: {d.fileName}</span>
            <button type="button" className="text-accent hover:underline" onClick={() => setD((x) => ({ ...x, fileKey: null, fileName: null }))}>Remove file</button>
          </p>
        )}
        <Field label="What the agent may say about it" hint="One or two sentences. Only state what is true." className="sm:col-span-2">
          <Textarea rows={2} maxLength={500} value={d.description} onChange={(e) => set('description', e.target.value)} />
        </Field>
        {portfolio && (
          <>
            <Field label="Client name" hint="Only if the client allowed us to name them.">
              <Input value={d.clientName ?? ''} maxLength={120} onChange={(e) => set('clientName', e.target.value)} />
            </Field>
            <Field label="Industry">
              <Input value={d.industry ?? ''} maxLength={120} onChange={(e) => set('industry', e.target.value)} />
            </Field>
            <Field label="Result" hint="A real outcome, e.g. 2,000 orders in the first month." className="sm:col-span-2">
              <Input value={d.result ?? ''} maxLength={300} onChange={(e) => set('result', e.target.value)} />
            </Field>
          </>
        )}
        <Field label="Products it shows" hint="Agents send it only for these products. None ticked = any product." className="sm:col-span-2">
          <div className="grid grid-cols-2 gap-1 text-sm">
            {offerings.map((o) => (
              <label key={o.slug} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={d.offeringSlugs.includes(o.slug)}
                  onChange={(e) => set('offeringSlugs', e.target.checked ? [...d.offeringSlugs, o.slug] : d.offeringSlugs.filter((s) => s !== o.slug))}
                />
                {o.name}
              </label>
            ))}
          </div>
        </Field>
      </div>
      {error && <p className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}
    </Dialog>
  );
}
