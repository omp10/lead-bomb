'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { use, useEffect, useState } from 'react';
import { Button, Card, ErrorBox, Field, Input, Notice, PageHeader, Spinner, Textarea, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useCan } from '@/lib/session';
import type { AgentsResponse, SalesAgent } from '../page';
import { Link } from '@/lib/nav';

type ListField = 'industries' | 'searchQueries' | 'buyingSignals' | 'disqualifiers' | 'painPoints' | 'qualifyingQuestions' | 'objections';
type TextField = 'name' | 'description' | 'targetProfile' | 'openingAngle' | 'tone';

const LISTS: { field: ListField; label: string; hint: string; rows: number }[] = [
  { field: 'industries', label: 'Business types to search', hint: 'One per line, as Google Maps names them: restaurant, cloud kitchen, bakery', rows: 5 },
  { field: 'searchQueries', label: 'Search templates', hint: 'One per line. {city} and {country} are filled in for each area: "restaurants in {city}"', rows: 6 },
  { field: 'buyingSignals', label: 'Buying signals', hint: 'Evidence that a business needs us now. One per line.', rows: 5 },
  { field: 'disqualifiers', label: 'Not a fit', hint: 'Businesses the agent should drop. One per line.', rows: 3 },
  { field: 'painPoints', label: 'Pain points', hint: 'Problems the messages speak to, one per line. Follow-ups use a different one each time.', rows: 4 },
  { field: 'qualifyingQuestions', label: 'Qualifying questions', hint: 'The agent asks at most one per message, only ones not yet answered.', rows: 5 },
  { field: 'objections', label: 'Objection answers', hint: 'One per line as: objection => approved answer. The agent may only use these answers.', rows: 5 },
];

const toText = (xs: string[]) => xs.join('\n');
const toList = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

export default function PlaybookPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = use(params);
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const canEdit = can('campaigns:manage');
  const q = useQuery({ queryKey: ['sales-agent', key], queryFn: () => api.get<SalesAgent>(`sales-agents/${key}`) });
  const offerings = useQuery({ queryKey: ['sales-agents'], queryFn: () => api.get<AgentsResponse>('sales-agents') });
  const [text, setText] = useState<Record<TextField, string>>({ name: '', description: '', targetProfile: '', openingAngle: '', tone: '' });
  const [lists, setLists] = useState<Record<ListField, string>>({ industries: '', searchQueries: '', buyingSignals: '', disqualifiers: '', painPoints: '', qualifyingQuestions: '', objections: '' });
  const [products, setProducts] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const a = q.data;
    if (!a) return;
    setText({ name: a.name, description: a.description, targetProfile: a.targetProfile, openingAngle: a.openingAngle, tone: a.tone ?? '' });
    setLists({
      industries: toText(a.industries), searchQueries: toText(a.searchQueries), buyingSignals: toText(a.buyingSignals), disqualifiers: toText(a.disqualifiers),
      painPoints: toText(a.painPoints), qualifyingQuestions: toText(a.qualifyingQuestions), objections: toText(a.objections),
    });
    setProducts(a.offeringSlugs);
  }, [q.data]);

  const badObjections = toList(lists.objections).filter((l) => l.split('=>').length !== 2);

  const save = async () => {
    setSaving(true);
    try {
      await api.put(`sales-agents/${key}`, {
        name: text.name, description: text.description, targetProfile: text.targetProfile, openingAngle: text.openingAngle, tone: text.tone.trim() || null,
        industries: toList(lists.industries), searchQueries: toList(lists.searchQueries), buyingSignals: toList(lists.buyingSignals), disqualifiers: toList(lists.disqualifiers),
        painPoints: toList(lists.painPoints), qualifyingQuestions: toList(lists.qualifyingQuestions), objections: toList(lists.objections), offeringSlugs: products,
      });
      toast('Playbook saved; the agent uses it from its next step');
      qc.invalidateQueries({ queryKey: ['sales-agent', key] });
      qc.invalidateQueries({ queryKey: ['sales-agents'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;

  return (
    <>
      <Link href="/sales-agents" className="mb-2 inline-flex items-center gap-1 text-sm text-fg-muted hover:text-fg"><ArrowLeft className="size-4" /> Sales agents</Link>
      <PageHeader
        title={`${q.data.name} playbook`}
        description="Everything here goes into the agent's searches, scoring, emails and WhatsApp replies. Prices and features still come only from approved product information."
        actions={canEdit ? <Button variant="primary" loading={saving} disabled={badObjections.length > 0} onClick={save}>Save playbook</Button> : null}
      />
      <fieldset disabled={!canEdit} className="grid gap-4 lg:grid-cols-2">
        <Card title="Who and how">
          <div className="space-y-3">
            <Field label="Name"><Input value={text.name} onChange={(e) => setText({ ...text, name: e.target.value })} maxLength={80} /></Field>
            <Field label="Short description"><Input value={text.description} onChange={(e) => setText({ ...text, description: e.target.value })} maxLength={500} /></Field>
            <Field label="Ideal customer" hint="Who this agent sells to, in plain words."><Textarea rows={4} value={text.targetProfile} onChange={(e) => setText({ ...text, targetProfile: e.target.value })} maxLength={1500} /></Field>
            <Field label="Opening angle" hint="The problem the first message opens with."><Textarea rows={3} value={text.openingAngle} onChange={(e) => setText({ ...text, openingAngle: e.target.value })} maxLength={600} /></Field>
            <Field label="Tone"><Input value={text.tone} onChange={(e) => setText({ ...text, tone: e.target.value })} maxLength={300} /></Field>
          </div>
        </Card>
        <Card title="Products it sells">
          <p className="mb-2 text-sm text-fg-muted">The first one ticked is its main product.</p>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {(offerings.data?.offerings ?? []).map((o) => {
              const i = products.indexOf(o.slug);
              return (
                <label key={o.slug} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={i >= 0} onChange={(e) => setProducts(e.target.checked ? [...products, o.slug] : products.filter((s) => s !== o.slug))} />
                  {o.name}
                  {i === 0 && <span className="text-xs text-fg-muted">(main)</span>}
                </label>
              );
            })}
          </div>
        </Card>
        {LISTS.map((l) => (
          <Card key={l.field} title={l.label}>
            <Textarea rows={l.rows} value={lists[l.field]} onChange={(e) => setLists({ ...lists, [l.field]: e.target.value })} aria-label={l.label} />
            <p className="mt-1.5 text-xs text-fg-muted">{l.hint}</p>
            {l.field === 'objections' && badObjections.length > 0 && (
              <div className="mt-2"><Notice tone="red">{badObjections.length} line(s) need the form: objection =&gt; answer</Notice></div>
            )}
          </Card>
        ))}
      </fieldset>
    </>
  );
}
