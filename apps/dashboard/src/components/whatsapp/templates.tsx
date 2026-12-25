'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, Dialog, Empty, ErrorBox, Field, Input, Notice, Select, Spinner, Textarea, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { label } from '@/lib/labels';
import { useCan } from '@/lib/session';
import type { Audience, Overview, Template } from './types';

const FIELDS = [
  { value: 'first_name', label: 'First name' },
  { value: 'company_name', label: 'Business name' },
  { value: 'city', label: 'City' },
  { value: 'product', label: 'Product we offer' },
  { value: 'our_company', label: 'Our company name' },
  { value: 'text:', label: 'Fixed text…' },
];
const FIRST_CHOICE = ['first_name', 'our_company', 'product', 'company_name', 'city'];

export const useTemplates = () => useQuery({ queryKey: ['whatsapp', 'templates'], queryFn: () => api.get<Template[]>('whatsapp/templates') });
export const usable = (t: Template) => t.status === 'APPROVED' && !t.unusable && t.category !== 'AUTHENTICATION';
export const allFilled = (v: string[]) => v.every((x) => x.trim() !== '' && x.replace(/^text:/, '').trim() !== '');

export const Bubble = ({ text }: { text: string }) => <div className="rounded-lg bg-emerald-500/10 p-3 text-sm whitespace-pre-wrap text-fg ring-1 ring-emerald-500/20">{text}</div>;

function sample(v: string, ex: Audience['example']) {
  if (v.startsWith('text:')) return v.slice(5) || '…';
  return { first_name: ex?.fullName?.split(/\s+/)[0] ?? 'there', company_name: ex?.companyName ?? 'Their business', city: ex?.city ?? 'your city', product: 'our product', our_company: 'our company' }[v] ?? '…';
}

/** Choose a template, then what fills each of its blanks, with a preview of the message. */
export function TemplatePicker({ templates, id, onId, values, onValues, example, name }: { templates: Template[]; id: string; onId: (id: string) => void; values: string[]; onValues: (v: string[]) => void; example: Audience['example']; name: string }) {
  const t = templates.find((x) => x.id === id);
  const choose = (next: string) => {
    onId(next);
    onValues((templates.find((x) => x.id === next)?.blanks ?? []).map((_, i) => FIRST_CHOICE[i] ?? 'first_name'));
  };
  const set = (i: number, v: string) => onValues(values.map((x, j) => (j === i ? v : x)));
  return (
    <div className="space-y-3">
      <Field label={name}>
        <Select value={id} onChange={(e) => choose(e.target.value)} options={[{ value: '', label: 'Choose a template' }, ...templates.map((x) => ({ value: x.id, label: `${x.name} (${x.language})` }))]} />
      </Field>
      {t?.blanks.map((b, i) => {
        const fixed = values[i]?.startsWith('text:') ?? false;
        return (
          <Field key={b} label={`Blank {{${b}}}`}>
            <span className="flex gap-2">
              <Select value={fixed ? 'text:' : (values[i] ?? '')} onChange={(e) => set(i, e.target.value)} options={FIELDS} />
              {fixed && <Input aria-label={`Text for blank ${b}`} value={values[i]!.slice(5)} maxLength={200} onChange={(e) => set(i, `text:${e.target.value}`)} />}
            </span>
          </Field>
        );
      })}
      {t && <Bubble text={t.body.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (all, b: string) => (t.blanks.includes(b) ? sample(values[t.blanks.indexOf(b)] ?? '', example) : all))} />}
    </div>
  );
}

export function Templates({ o }: { o: Overview }) {
  const qc = useQueryClient();
  const toast = useToast();
  const can = useCan();
  const q = useTemplates();
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [opening, setOpening] = useState(false);
  const byHand = o.provider === 'aisensy' || !o.connected;
  const sync = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ found: number; approved: number }>('whatsapp/templates/sync', {});
      toast(`${r.found} templates, ${r.approved} approved`, 'ok');
      qc.invalidateQueries({ queryKey: ['whatsapp'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <Card title="Opening template" actions={can('settings:manage') && <Button size="sm" onClick={() => setOpening(true)}>{o.opening ? 'Change' : 'Choose'}</Button>}>
        <p className="text-sm text-fg-muted">
          {o.opening ? <>In use: <strong className="text-fg">{o.opening.name}</strong> ({o.opening.language}). </> : 'None chosen. '}
          It goes out when someone says yes on a call, and when you write to a person whose last message is older than 24 hours.
        </p>
      </Card>
      <Card
        title="Templates"
        padded={false}
        actions={
          can('campaigns:manage') &&
          (byHand ? (
            <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add template</Button>
          ) : (
            <Button size="sm" loading={busy} disabled={!o.canListTemplates} icon={<RefreshCw className="size-4" />} onClick={sync}>Refresh</Button>
          ))
        }
      >
        {!byHand && !o.canListTemplates && (
          <div className="p-4">
            <Notice tone="amber">The WhatsApp Business Account id is missing on the server, so templates cannot be read.</Notice>
          </div>
        )}
        {q.isLoading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorBox error={q.error} />
        ) : !q.data?.length ? (
          <div className="p-4">
            <Empty title="No templates yet">
              WhatsApp must approve the first message. Write it in {o.provider === 'meta' ? 'WhatsApp Manager' : o.providerName}, wait for approval, then {byHand ? 'add it here with the same text' : 'press Refresh'}.
            </Empty>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {q.data.map((t) => (
              <li key={t.id} className="space-y-2 p-4">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{t.name}</span>
                  <span className="text-fg-muted">{t.language}</span>
                  <Badge tone={t.status === 'APPROVED' ? 'green' : t.status === 'PENDING' ? 'amber' : 'red'}>{label(t.status)}</Badge>
                  <Badge>{label(t.category)}</Badge>
                  {t.unusable && <Badge tone="amber">{t.unusable}</Badge>}
                </div>
                <p className="text-sm whitespace-pre-wrap text-fg-muted">{t.body}</p>
                {t.buttons.length > 0 && <p className="text-xs text-fg-muted">Buttons: {t.buttons.join(', ')}</p>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {adding && <AddTemplate o={o} onClose={() => setAdding(false)} />}
      {opening && <OpeningTemplate templates={(q.data ?? []).filter(usable)} onClose={() => setOpening(false)} />}
    </div>
  );
}

function OpeningTemplate({ templates, onClose }: { templates: Template[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [id, setId] = useState('');
  const [values, setValues] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.put('whatsapp/opening-template', { templateId: id, variables: values });
      toast('Opening template saved', 'ok');
      qc.invalidateQueries({ queryKey: ['whatsapp'] });
      onClose();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Opening template"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!id || !allFilled(values)} onClick={save}>Save</Button>
        </>
      }
    >
      {templates.length ? <TemplatePicker name="Template" templates={templates} id={id} onId={setId} values={values} onValues={setValues} example={null} /> : <Notice tone="amber">No approved template yet.</Notice>}
    </Dialog>
  );
}

function AddTemplate({ o, onClose }: { o: Overview; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ name: '', language: 'en', category: 'MARKETING', body: '' });
  const [busy, setBusy] = useState(false);
  const aisensy = o.provider === 'aisensy';
  const save = async () => {
    setBusy(true);
    try {
      await api.post('whatsapp/templates', f);
      toast('Template added', 'ok');
      qc.invalidateQueries({ queryKey: ['whatsapp'] });
      onClose();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add a template"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!f.name.trim() || f.body.trim().length < 5} onClick={save}>Add</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={aisensy ? 'AiSensy campaign name' : 'Template name'} hint={aisensy ? 'The API campaign in AiSensy. It must be Live.' : undefined}>
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Language">
            <Select value={f.language} onChange={(e) => setF({ ...f, language: e.target.value })} options={[{ value: 'en', label: 'English' }, { value: 'hi', label: 'Hindi' }, { value: 'ar', label: 'Arabic' }]} />
          </Field>
          <Field label="Type">
            <Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} options={[{ value: 'MARKETING', label: 'Marketing' }, { value: 'UTILITY', label: 'Utility' }]} />
          </Field>
        </div>
        <Field label="Text, exactly as approved" hint="Write blanks as {{1}}, {{2}}.">
          <Textarea rows={5} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
        </Field>
      </div>
    </Dialog>
  );
}
