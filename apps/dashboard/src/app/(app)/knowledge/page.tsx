'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, Checkbox, ConfirmButton, Dialog, Empty, ErrorBox, Field, Input, MockBadge, Notice, PageHeader, Select, Spinner, Table, Tabs, Textarea, useToast } from '@/components/ui';
import { api, errorMessage, qs } from '@/lib/api';
import { ago } from '@/lib/format';
import { label, statusTone } from '@/lib/labels';
import { useCan } from '@/lib/session';

const KINDS = ['PRODUCT_DOC', 'SERVICE_DOC', 'PRICING', 'SALES_POLICY', 'FEATURE', 'CASE_STUDY', 'PORTFOLIO', 'FAQ', 'TECHNICAL', 'NEGOTIATION', 'OBJECTION_HANDLING', 'COMPANY', 'OTHER'];

interface Doc { id: string; title: string; kind: string; source: string; sourceUrl: string | null; status: string; isApproved: boolean; isActive: boolean; version: number; error: string | null; updatedAt: string; _count: { chunks: number } }
interface Answer { answer: string; citations: number[]; grounded: boolean; needsHuman: boolean; reasonForHuman: string | null; passages: { documentId: string; title: string; sourceUrl: string | null; similarity: number }[]; isMock: boolean; costUsd: number }

function AddDialog({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<'text' | 'url' | 'upload'>('text');
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState('FAQ');
  const [content, setContent] = useState('');
  const [url, setUrl] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const ready = mode === 'text' ? title.trim() && content.trim() : mode === 'url' ? url.trim() : file;
  const save = async () => {
    setBusy(true);
    try {
      if (mode === 'text') await api.post('knowledge/text', { title: title.trim(), kind, content, isApproved: approved });
      if (mode === 'url') await api.post('knowledge/url', { ...(title.trim() ? { title: title.trim() } : {}), url: url.trim(), kind, isApproved: approved });
      if (mode === 'upload') {
        const fd = new FormData();
        fd.set('file', file!);
        fd.set('kind', kind);
        if (title.trim()) fd.set('title', title.trim());
        fd.set('isApproved', String(approved));
        await api.post('knowledge/upload', fd);
      }
      toast('Added: it is being processed');
      qc.invalidateQueries({ queryKey: ['knowledge'] });
      onClose();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open wide onClose={() => !busy && onClose()} title="Add knowledge" footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" loading={busy} disabled={!ready} onClick={save}>Add</Button></>}>
      <Tabs value={mode} onChange={setMode} tabs={[{ value: 'text', label: 'Write or paste' }, { value: 'url', label: 'From a web page' }, { value: 'upload', label: 'Upload a file' }]} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={mode === 'text' ? 'Title *' : 'Title'}><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></Field>
        <Field label="Kind"><Select value={kind} onChange={(e) => setKind(e.target.value)} options={KINDS.map((k) => ({ value: k, label: label(k) }))} /></Field>
        {mode === 'text' && <Field label="Content *" className="sm:col-span-2"><Textarea value={content} onChange={(e) => setContent(e.target.value)} rows={10} /></Field>}
        {mode === 'url' && <Field label="Page address *" className="sm:col-span-2" hint="Public pages only, e.g. appzeto.com pages"><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://appzeto.com/…" /></Field>}
        {mode === 'upload' && <Field label="File *" className="sm:col-span-2" hint="Text files up to 5 MB: .txt, .md, .html, .csv, .json. For PDF or Word, paste the text instead."><input type="file" accept=".txt,.md,.markdown,.html,.htm,.csv,.json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="block w-full text-sm" /></Field>}
      </div>
      <div className="mt-3"><Checkbox label="Approved: the AI may use this with prospects" checked={approved} onChange={setApproved} /></div>
      {approved && <div className="mt-2"><Notice>Only approve material you are happy for the AI to state as fact to prospects.</Notice></div>}
    </Dialog>
  );
}

function AskPanel() {
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [a, setA] = useState<Answer | null>(null);
  const toast = useToast();
  return (
    <Card title={<span className="flex items-center gap-2"><Sparkles className="size-4" /> Ask the knowledge base</span>}>
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            setA(await api.post<Answer>('knowledge/ask', { question: question.trim() }));
          } catch (err) {
            toast(errorMessage(err), 'error');
          } finally {
            setBusy(false);
          }
        }}
      >
        <Input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="e.g. Does Appzeto Food support multiple branches?" maxLength={2000} />
        <Button type="submit" variant="primary" loading={busy} disabled={question.trim().length < 2}>Ask</Button>
      </form>
      {a && (
        <div className="mt-3 space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {a.isMock && <MockBadge what="Mock AI" />}
            <Badge tone={a.grounded ? 'green' : 'amber'}>{a.grounded ? 'Backed by approved material' : 'Not fully backed'}</Badge>
            {a.needsHuman && <Badge tone="amber" title={a.reasonForHuman ?? undefined}>A person should answer</Badge>}
          </div>
          <div className="prose-msg text-sm">{a.answer}</div>
          {a.passages.length > 0 && (
            <ol className="list-decimal space-y-0.5 pl-5 text-xs text-fg-muted">
              {a.passages.map((p, i) => <li key={i} className={a.citations.includes(i + 1) ? 'text-fg' : ''}>{p.title} ({Math.round(p.similarity * 100)}%)</li>)}
            </ol>
          )}
        </div>
      )}
    </Card>
  );
}

export default function KnowledgePage() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const q = useQuery({ queryKey: ['knowledge', kind, status, search], queryFn: () => api.get<Doc[]>(`knowledge${qs({ kind, status, q: search })}`), refetchInterval: (query) => (query.state.data?.some((d) => ['PENDING', 'PROCESSING'].includes(d.status)) ? 4000 : false) });
  const manage = can('knowledge:manage');
  const patch = async (id: string, body: object, ok: string) => {
    try {
      await api.patch(`knowledge/${id}`, body);
      toast(ok);
      qc.invalidateQueries({ queryKey: ['knowledge'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  const post = async (path: string, ok: string) => {
    try {
      await api.post(path);
      toast(ok);
      qc.invalidateQueries({ queryKey: ['knowledge'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
      throw e;
    }
  };

  return (
    <>
      <PageHeader
        title="Knowledge base"
        description="Approved documents are the only Appzeto facts the AI may state to prospects."
        actions={manage && (
          <>
            <ConfirmButton icon={<RefreshCw className="size-4" />} title="Sync product documents?" body="Creates or updates one document per catalogue item from its summary and features." confirmLabel="Sync" onConfirm={() => post('knowledge/sync-offerings', 'Product documents synced')}>Sync catalogue</ConfirmButton>
            <ConfirmButton title="Re-index everything?" body="Recomputes the search vectors of every document. Needed after switching AI_MODE or the embedding model; costs a little embedding usage in live mode." confirmLabel="Re-index" onConfirm={() => post('knowledge/reindex-all', 'Re-indexing started')}>Re-index all</ConfirmButton>
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add</Button>
          </>
        )}
      />
      <div className="mb-4"><AskPanel /></div>
      <div className="mb-3 grid gap-2 sm:grid-cols-3">
        <Input placeholder="Search titles…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
        <Select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)} options={[{ value: '', label: 'All kinds' }, ...KINDS.map((k) => ({ value: k, label: label(k) }))]} />
        <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} options={[{ value: '', label: 'Any status' }, 'PENDING', 'PROCESSING', 'READY', 'FAILED'].map((s) => (typeof s === 'string' ? { value: s, label: label(s) } : s))} />
      </div>
      <Card padded={false}>
        {q.isLoading ? (
          <Spinner />
        ) : q.error ? (
          <div className="p-4"><ErrorBox error={q.error} onRetry={() => q.refetch()} /></div>
        ) : !q.data?.length ? (
          <Empty title="No documents" icon={<BookOpen className="size-8" />}>Add product docs, FAQs, case studies and policies.</Empty>
        ) : (
          <Table>
            <thead><tr><th>Document</th><th>Status</th><th>Use with prospects</th><th className="hidden md:table-cell">Updated</th>{manage && <th />}</tr></thead>
            <tbody>
              {q.data.map((d) => (
                <tr key={d.id}>
                  <td>
                    <div className="font-medium">{d.title}</div>
                    <div className="text-xs text-fg-muted">{label(d.kind)} · {label(d.source)} · {d._count.chunks} passages{d.version > 1 ? ` · v${d.version}` : ''}</div>
                    {d.error && <div className="text-xs text-red-600 dark:text-red-400">{d.error}</div>}
                  </td>
                  <td><Badge tone={statusTone(d.status)}>{label(d.status)}</Badge>{!d.isActive && <div className="mt-1"><Badge>Inactive</Badge></div>}</td>
                  <td>
                    {manage ? (
                      <Checkbox label={d.isApproved ? 'Approved' : 'Not approved'} checked={d.isApproved} onChange={(v) => patch(d.id, { isApproved: v }, v ? 'Approved for prospects' : 'No longer used with prospects')} />
                    ) : (
                      <Badge tone={d.isApproved ? 'green' : 'gray'}>{d.isApproved ? 'Approved' : 'Not approved'}</Badge>
                    )}
                  </td>
                  <td className="hidden whitespace-nowrap text-fg-muted md:table-cell">{ago(d.updatedAt)}</td>
                  {manage && (
                    <td>
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => patch(d.id, { isActive: !d.isActive }, d.isActive ? 'Deactivated' : 'Activated')}>{d.isActive ? 'Deactivate' : 'Activate'}</Button>
                        <Button size="sm" variant="ghost" onClick={() => post(`knowledge/${d.id}/reprocess`, 'Reprocessing').catch(() => undefined)}>Reprocess</Button>
                        <ConfirmButton size="sm" variant="ghost" danger icon={<Trash2 className="size-3.5" />} title={`Delete “${d.title}”?`} body="The document and its passages are permanently deleted. This cannot be undone. To keep it but stop using it, deactivate it instead." confirmLabel="Delete permanently" onConfirm={async () => {
                          try {
                            await api.del(`knowledge/${d.id}`);
                            toast('Deleted');
                            qc.invalidateQueries({ queryKey: ['knowledge'] });
                          } catch (e) {
                            toast(errorMessage(e), 'error');
                            throw e;
                          }
                        }}>
                          <span className="sr-only">Delete</span>
                        </ConfirmButton>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {adding && <AddDialog onClose={() => setAdding(false)} />}
    </>
  );
}
