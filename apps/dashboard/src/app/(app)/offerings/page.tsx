'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Package, Plus } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, Checkbox, Dialog, Empty, ErrorBox, Field, Input, PageHeader, Select, Spinner, Textarea, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useCan } from '@/lib/session';

interface Offering {
  id: string;
  slug: string;
  kind: 'PRODUCT' | 'SERVICE';
  name: string;
  category: string;
  summary: string;
  description: string | null;
  features: string[];
  targetIndustries: string[];
  idealCustomerHints: string[];
  websiteUrl: string | null;
  pricingGuidance: string | null;
  priceMinUsd: string | number | null;
  priceMaxUsd: string | number | null;
  isActive: boolean;
  verifiedOnWebsite: boolean;
  sortOrder: number;
  caseStudies?: { id: string; title: string; isApproved: boolean }[];
}

const EMPTY: Offering = { id: '', slug: '', kind: 'PRODUCT', name: '', category: '', summary: '', description: null, features: [], targetIndustries: [], idealCustomerHints: [], websiteUrl: null, pricingGuidance: null, priceMinUsd: null, priceMaxUsd: null, isActive: true, verifiedOnWebsite: false, sortOrder: 0 };
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);

function OfferingDialog({ initial, onClose }: { initial: Offering; onClose: () => void }) {
  const isNew = !initial.id;
  const [o, setO] = useState(initial);
  const [text, setText] = useState({ features: initial.features.join('\n'), industries: initial.targetIndustries.join('\n'), hints: initial.idealCustomerHints.join('\n') });
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const set = <K extends keyof Offering>(k: K, v: Offering[K]) => setO((x) => ({ ...x, [k]: v }));
  const save = async () => {
    setBusy(true);
    const num = (v: string | number | null) => (v === null || v === '' ? null : Number(v));
    const body = {
      slug: o.slug || slugify(o.name), kind: o.kind, name: o.name.trim(), category: o.category.trim(), summary: o.summary.trim(),
      description: o.description?.trim() || null, features: lines(text.features), targetIndustries: lines(text.industries), idealCustomerHints: lines(text.hints),
      websiteUrl: o.websiteUrl?.trim() || null, pricingGuidance: o.pricingGuidance?.trim() || null, priceMinUsd: num(o.priceMinUsd), priceMaxUsd: num(o.priceMaxUsd),
      isActive: o.isActive, verifiedOnWebsite: o.verifiedOnWebsite, sortOrder: Number(o.sortOrder) || 0,
    };
    try {
      if (isNew) await api.post('offerings', body);
      else await api.patch(`offerings/${o.id}`, body);
      toast('Saved');
      qc.invalidateQueries({ queryKey: ['offerings'] });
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
      wide
      onClose={() => !busy && onClose()}
      title={isNew ? 'New product or service' : `Edit ${initial.name}`}
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" loading={busy} disabled={!o.name.trim() || !o.category.trim() || !o.summary.trim()} onClick={save}>Save</Button></>}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name *"><Input value={o.name} onChange={(e) => set('name', e.target.value)} maxLength={120} /></Field>
        <Field label="Kind"><Select value={o.kind} onChange={(e) => set('kind', e.target.value as Offering['kind'])} options={[{ value: 'PRODUCT', label: 'Ready-made product' }, { value: 'SERVICE', label: 'Service' }]} /></Field>
        <Field label="Category *"><Input value={o.category} onChange={(e) => set('category', e.target.value)} maxLength={80} /></Field>
        <Field label="Slug" hint="Lowercase, letters, numbers and dashes"><Input value={o.slug} onChange={(e) => set('slug', e.target.value)} placeholder={slugify(o.name)} maxLength={80} /></Field>
        <Field label="Summary *" className="sm:col-span-2" hint="One or two sentences. The AI may quote this to prospects."><Textarea value={o.summary} onChange={(e) => set('summary', e.target.value)} rows={2} maxLength={1000} /></Field>
        <Field label="Features" hint="One per line"><Textarea value={text.features} onChange={(e) => setText({ ...text, features: e.target.value })} rows={4} /></Field>
        <Field label="Ideal customer signs" hint="One per line; used for matching"><Textarea value={text.hints} onChange={(e) => setText({ ...text, hints: e.target.value })} rows={4} /></Field>
        <Field label="Target industries" hint="One per line"><Textarea value={text.industries} onChange={(e) => setText({ ...text, industries: e.target.value })} rows={3} /></Field>
        <Field label="Description"><Textarea value={o.description ?? ''} onChange={(e) => set('description', e.target.value)} rows={3} maxLength={20000} /></Field>
        <Field label="Page on appzeto.com"><Input value={o.websiteUrl ?? ''} onChange={(e) => set('websiteUrl', e.target.value)} placeholder="https://appzeto.com/…" /></Field>
        <Field label="Sort order"><Input type="number" value={o.sortOrder} onChange={(e) => set('sortOrder', Number(e.target.value))} /></Field>
        <Field label="Price from (USD)" hint="Internal; the AI never quotes prices"><Input type="number" min={0} value={o.priceMinUsd ?? ''} onChange={(e) => set('priceMinUsd', e.target.value)} /></Field>
        <Field label="Price to (USD)"><Input type="number" min={0} value={o.priceMaxUsd ?? ''} onChange={(e) => set('priceMaxUsd', e.target.value)} /></Field>
        <Field label="Pricing guidance (internal)" className="sm:col-span-2"><Textarea value={o.pricingGuidance ?? ''} onChange={(e) => set('pricingGuidance', e.target.value)} rows={2} maxLength={5000} /></Field>
      </div>
      <div className="mt-3 flex flex-wrap gap-4">
        <Checkbox label="Active (offered in matching and outreach)" checked={o.isActive} onChange={(v) => set('isActive', v)} />
        <Checkbox label="Checked against the website" checked={o.verifiedOnWebsite} onChange={(v) => set('verifiedOnWebsite', v)} />
      </div>
    </Dialog>
  );
}

export default function OfferingsPage() {
  const can = useCan();
  const q = useQuery({ queryKey: ['offerings'], queryFn: () => api.get<Offering[]>('offerings') });
  const [editing, setEditing] = useState<Offering | null>(null);
  return (
    <>
      <PageHeader
        title="Catalogue"
        description="Appzeto's products and services. Matching, outreach and the knowledge base all read from here."
        actions={can('offerings:manage') && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing(EMPTY)}>Add</Button>}
      />
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data?.length ? (
        <Card><Empty title="The catalogue is empty" icon={<Package className="size-8" />} /></Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {q.data.map((o) => (
            <Card
              key={o.id}
              title={<span className="flex items-center gap-2">{o.name}{!o.isActive && <Badge>Inactive</Badge>}</span>}
              actions={can('offerings:manage') && <Button size="sm" variant="ghost" onClick={() => setEditing(o)}>Edit</Button>}
            >
              <div className="mb-2 flex flex-wrap gap-1">
                <Badge tone="violet">{o.kind === 'PRODUCT' ? 'Product' : 'Service'}</Badge>
                <Badge>{o.category}</Badge>
                {o.verifiedOnWebsite && <Badge tone="green">On website</Badge>}
              </div>
              <p className="text-sm text-fg-muted">{o.summary}</p>
              {o.targetIndustries.length > 0 && <div className="mt-2 text-xs text-fg-muted">For: {o.targetIndustries.join(', ')}</div>}
              {o.websiteUrl && (
                <a href={o.websiteUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs text-accent hover:underline">
                  {o.websiteUrl.replace(/^https?:\/\//, '')} <ExternalLink className="size-3" />
                </a>
              )}
            </Card>
          ))}
        </div>
      )}
      {editing && <OfferingDialog initial={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
