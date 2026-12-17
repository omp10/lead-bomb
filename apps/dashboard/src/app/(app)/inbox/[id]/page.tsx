'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowLeft, Bot, CalendarPlus, ExternalLink, Hand, Pause, Phone, Play, Send, User } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ApprovalEditor } from '@/components/approval';
import { AutoSendCard } from '@/components/auto-send';
import { Badge, Button, Card, ConfirmButton, ErrorBox, MockBadge, Notice, Spinner, Textarea, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { ago, fmtDateTime } from '@/lib/format';
import { label, statusTone, tempTone } from '@/lib/labels';
import { useCan, useMe } from '@/lib/session';
import type { Desk } from '@/lib/desk';
import { Link, useRightDesk, useRouter } from '@/lib/nav';

interface Meta {
  kind?: string;
  aiMock?: boolean;
  channelMock?: boolean;
  intent?: string;
  confidence?: number;
  escalation?: string[];
  guardrails?: { rule?: string; detail?: string }[];
  injectionSuspected?: boolean;
  automated?: string;
  editedByHuman?: boolean;
  meetingProposal?: { slots: { start: string; end: string }[]; timezone: string };
  calendarMock?: boolean;
}
interface Msg {
  id: string;
  direction: 'INBOUND' | 'OUTBOUND';
  authorType: 'PROSPECT' | 'AI' | 'HUMAN' | 'SYSTEM';
  authorUserId: string | null;
  body: string;
  status: string;
  error: string | null;
  meta: Meta | null;
  sentAt: string | null;
  createdAt: string;
  approvals: { id: string; type: string; status: string; reason: string | null }[];
}
interface Conversation {
  /** The sides of the panel this belongs to. */
  desks: Desk[];
  phones: { name: string | null; number: string; label: string; doNotContact: boolean }[];
  id: string;
  channel: 'EMAIL' | 'WHATSAPP' | 'WEBCHAT';
  status: string;
  mode: 'AI' | 'HUMAN' | 'PAUSED';
  subject: string | null;
  summary: string | null;
  humanOwnerId: string | null;
  humanOwner: { id: string; name: string } | null;
  lead: { id: string; stage: string; temperature: string; aiPaused: boolean; company: { name: string; website: string | null; city: string | null; industry: string | null }; offer: { name: string; why: string } | null; websiteProblems: { id: string; title: string }[]; facts: { id: string; key: string; value: string; createdAt: string }[] };
  contact: { id: string; fullName: string | null; title: string | null; email: string | null; phoneE164: string | null; consentStatus: string; emailStatus: string; timezone: string | null } | null;
  messages: Msg[];
  followUps: { id: string; status: string; sequenceStep: number; scheduledFor: string; reason: string | null; skipReason: string | null }[];
}

const AUTHOR: Record<string, { label: string; icon: React.ReactNode }> = {
  AI: { label: 'AI', icon: <Bot className="size-3" /> },
  HUMAN: { label: 'Person', icon: <User className="size-3" /> },
  SYSTEM: { label: 'System', icon: <Bot className="size-3" /> },
};
const KIND: Record<string, string> = {
  first_outreach: 'First email', follow_up: 'Follow-up', reply: 'Reply', human: 'Reply', meeting_proposal: 'Meeting times',
  meeting_confirmation: 'Booking confirmation', meeting_reminder: 'Reminder', meeting_cancelled: 'Cancellation',
};

/** Why we are writing to this business: what a person needs before approving. */
function WhyThisBusiness({ lead }: { lead: Conversation['lead'] }) {
  const { company, offer, websiteProblems } = lead;
  const place = [company.industry, company.city].filter(Boolean).join(' · ');
  const site = company.website && /^https?:\/\//i.test(company.website) ? company.website : null;
  return (
    <Card title="About this business">
      <div className="space-y-2.5 text-xs">
        {place && <div>{place}</div>}
        {site && <a href={site} target="_blank" rel="noreferrer noopener" className="inline-flex max-w-full items-center gap-1 text-accent hover:underline"><span className="truncate">{site.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</span><ExternalLink className="size-3 shrink-0" /></a>}
        {offer && <div><div className="text-fg-muted">What we offer them</div><div className="font-medium">{offer.name}</div><div className="mt-0.5 text-fg-muted">{offer.why}</div></div>}
        {websiteProblems.length > 0 && <div><div className="text-fg-muted">Found on their website</div><ul className="mt-0.5 list-disc space-y-0.5 pl-4">{websiteProblems.map((f) => <li key={f.id}>{f.title}</li>)}</ul></div>}
        {!place && !site && !offer && !websiteProblems.length && <div className="text-fg-muted">No details collected yet.</div>}
      </div>
    </Card>
  );
}

function MessageBubble({ m, conv, onDecided }: { m: Msg; conv: Conversation; onDecided: () => void }) {
  const mine = m.direction === 'OUTBOUND';
  const pending = m.approvals.find((a) => a.status === 'PENDING');
  const meta = m.meta ?? {};
  const can = useCan();
  const deciding = Boolean(pending) && can('approvals:decide');
  return (
    <div className={clsx('flex', mine ? 'justify-end' : 'justify-start')}>
      <div className={clsx('w-full max-w-[min(42rem,92%)] rounded-lg border p-3 shadow-xs', mine ? 'border-accent/20 bg-accent/5' : 'border-line bg-surface', ['REJECTED', 'FAILED'].includes(m.status) && 'opacity-70')}>
        <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-fg-muted">
          {mine ? (
            <span className="inline-flex items-center gap-1 font-medium text-fg">{AUTHOR[m.authorType]?.icon}{AUTHOR[m.authorType]?.label}</span>
          ) : (
            <span className="font-medium text-fg">{conv.contact?.fullName ?? conv.contact?.email ?? conv.contact?.phoneE164 ?? 'Prospect'}</span>
          )}
          {meta.kind && KIND[meta.kind] && <span>· {KIND[meta.kind]}</span>}
          <span>· {fmtDateTime(m.sentAt ?? m.createdAt)}</span>
          {mine && <Badge tone={statusTone(m.status)}>{label(m.status)}</Badge>}
          {meta.aiMock && <MockBadge what="Mock AI" />}
          {meta.channelMock && <MockBadge what={mine ? 'Not delivered (mock channel)' : 'Simulated (mock channel)'} />}
          {meta.calendarMock && <MockBadge what="Mock calendar" />}
          {meta.editedByHuman && <Badge tone="blue">Edited by a person</Badge>}
          {!mine && meta.intent && <Badge tone="violet">{label(meta.intent)}</Badge>}
          {!mine && meta.automated && <Badge>{label(meta.automated)}</Badge>}
          {!mine && meta.injectionSuspected && <Badge tone="red" title="The message contains instruction-like text; the AI treats it as data only">Instruction-like text</Badge>}
          {mine && typeof meta.confidence === 'number' && <span title="AI confidence">· {Math.round(meta.confidence * 100)}% sure</span>}
        </div>
        {!deciding && <div className="prose-msg text-sm text-fg">{m.body}</div>}
        {m.error && <div className="mt-2 text-xs text-red-600 dark:text-red-400">Error: {m.error}</div>}
        {mine && (meta.escalation?.length || meta.guardrails?.length) ? (
          <div className="mt-2 space-y-1 border-t border-line pt-2 text-xs text-fg-muted">
            {meta.escalation?.map((r, i) => <div key={i}>⚑ {r}</div>)}
            {meta.guardrails?.map((g, i) => <div key={`g${i}`}>⚠ {g.detail ?? g.rule}</div>)}
          </div>
        ) : null}
        {pending && deciding && (
          <div className="mt-2">
            <div className="mb-2 text-xs font-semibold text-amber-700 dark:text-amber-300">Waiting for approval · {label(pending.type)}</div>
            <ApprovalEditor onDone={onDecided} approval={{ ...pending, message: { id: m.id, body: m.body, conversation: { id: conv.id, channel: conv.channel, subject: conv.subject } } }} />
          </div>
        )}
      </div>
    </div>
  );
}

function Composer({ conv }: { conv: Conversation }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const { data: me } = useMe();
  const closed = conv.status === 'CLOSED';
  const takesOver = conv.mode !== 'HUMAN' || conv.humanOwnerId !== me?.id;
  return (
    <form
      className="border-t border-line bg-surface p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!text.trim()) return;
        setBusy(true);
        try {
          await api.post(`conversations/${conv.id}/messages`, { body: text.trim() });
          setText('');
          toast('Sending your reply');
          qc.invalidateQueries({ predicate: (q) => ['conversation', 'conversations'].includes(String(q.queryKey[0])) });
        } catch (err) {
          toast(errorMessage(err), 'error');
        } finally {
          setBusy(false);
        }
      }}
    >
      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={closed ? 'This conversation is closed.' : conv.channel === 'WEBCHAT' ? 'Reply in the chat window…' : `Reply by ${conv.channel === 'WHATSAPP' ? 'WhatsApp' : 'email'}…`}
        disabled={closed || busy}
        rows={3}
        maxLength={5000}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement).requestSubmit();
        }}
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-xs text-fg-muted">{takesOver && !closed ? 'Sending takes this conversation over from the AI. ' : ''}{conv.channel === 'WEBCHAT' ? 'They see it only while the chat is open on their screen, so call or email them if they have left. ' : ''}Ctrl+Enter to send.</span>
        <Button type="submit" variant="primary" size="sm" icon={<Send className="size-3.5" />} loading={busy} disabled={closed || !text.trim()}>
          Send
        </Button>
      </div>
    </form>
  );
}

function DevSimulate({ convId }: { convId: string }) {
  const [text, setText] = useState('');
  const toast = useToast();
  if (process.env.NODE_ENV === 'production') return null;
  return (
    <details className="rounded-md border border-dashed border-line p-3 text-sm">
      <summary className="cursor-pointer text-xs text-fg-muted">Developer: simulate a prospect reply</summary>
      <div className="mt-2 space-y-2">
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder="e.g. Option 2 works for me" />
        <Button
          size="sm"
          disabled={!text.trim()}
          onClick={async () => {
            try {
              await api.post(`dev/conversations/${convId}/simulate-inbound`, { text });
              setText('');
              toast('Simulated reply received');
            } catch (e) {
              toast(errorMessage(e), 'error');
            }
          }}
        >
          Simulate inbound
        </Button>
      </div>
    </details>
  );
}

export default function ConversationPage() {
  const { id } = useParams<{ id: string }>();
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['conversation', id], queryFn: () => api.get<Conversation>(`conversations/${id}`) });
  const bottom = useRef<HTMLDivElement>(null);
  const count = q.data?.messages.length;
  const router = useRouter();
  /** Only a first email that nobody has received yet: nothing to reply to, so the page is about deciding on the draft. */
  const shown = q.data?.messages.filter((m) => m.status !== 'REJECTED') ?? [];
  const unsent = shown.length > 0 && shown.every((m) => m.status === 'PENDING_APPROVAL');
  useEffect(() => {
    if (!unsent) bottom.current?.scrollIntoView({ block: 'end' }); // returns a promise in newer Chrome: never hand it to React as clean-up
  }, [count, unsent]);
  const openNext = async () => {
    if (!unsent) return;
    const next = await api.get<{ items: { id: string }[] }>('conversations?toApprove=true&limit=2').catch(() => null);
    const other = next?.items.find((x) => x.id !== id);
    if (other) router.push(`/inbox/${other.id}`);
    else if (next) toast('All drafts are done');
  };

  const moving = useRightDesk(q.data?.desks);
  if (q.isLoading || moving) return <Spinner />;
  if (q.error) return <div className="p-4"><ErrorBox error={q.error} onRetry={() => q.refetch()} /></div>;
  const c = q.data!;

  const action = async (path: string, ok: string) => {
    try {
      await api.post(`conversations/${id}/${path}`);
      toast(ok);
      qc.invalidateQueries({ predicate: (x) => ['conversation', 'conversations', 'overview'].includes(String(x.queryKey[0])) });
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  const visible = c.messages.filter((m) => m.status !== 'REJECTED' || m.approvals.length);

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-2.5">
        <Link href="/inbox" className="rounded p-1 text-fg-muted hover:bg-muted md:hidden" aria-label="Back to inbox">
          <ArrowLeft className="size-4" />
        </Link>
        <div className="min-w-0 flex-1">
          <Link href={`/leads/${c.lead.id}`} className="block truncate text-sm font-semibold hover:underline">{c.lead.company.name}</Link>
          <div className="truncate text-xs text-fg-muted">
            {c.contact?.fullName ? `${c.contact.fullName} · ` : ''}{c.channel === 'WEBCHAT' ? ['Website chat', c.contact?.phoneE164, c.contact?.email].filter(Boolean).join(' · ') : c.channel === 'WHATSAPP' ? c.contact?.phoneE164 : c.contact?.email}{c.subject ? ` · ${c.subject}` : ''}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {c.phones.map((p) =>
              p.doNotContact ? (
                <span key={p.number} className="inline-flex items-center gap-1 text-fg-muted"><Phone className="size-3" /><span className="line-through">{p.label}</span> asked us to stop</span>
              ) : (
                <a key={p.number} href={`tel:${p.number}`} className="inline-flex items-center gap-1 font-medium text-accent hover:underline"><Phone className="size-3" />{p.label}{p.name ? ` (${p.name})` : ''}</a>
              ),
            )}
            {!c.phones.length && <span className="text-fg-muted">No phone number found</span>}
          </div>
        </div>
        {unsent ? <Badge tone="amber">Draft, not sent yet</Badge> : <Badge tone={statusTone(c.mode)}>{c.mode === 'AI' ? 'AI replying' : c.mode === 'HUMAN' ? `Person${c.humanOwner ? `: ${c.humanOwner.name}` : ''}` : 'Paused'}</Badge>}
        {c.status === 'CLOSED' && <Badge>Closed</Badge>}
        {can('conversations:reply') && !unsent && c.status !== 'CLOSED' && (
          <div className="flex flex-wrap gap-1.5">
            {c.mode !== 'HUMAN' && <Button size="sm" icon={<Hand className="size-3.5" />} onClick={() => action('takeover', 'You have taken over; the AI will not reply')}>Take over</Button>}
            {c.mode !== 'AI' && (
              <ConfirmButton size="sm" icon={<Play className="size-3.5" />} title="Hand back to the AI?" body="The AI will answer new messages again, within the usual guardrails and approval rules." confirmLabel="Hand back" onConfirm={() => action('release', 'Handed back to the AI')}>
                Hand back to AI
              </ConfirmButton>
            )}
            {c.mode !== 'PAUSED' && <Button size="sm" variant="ghost" icon={<Pause className="size-3.5" />} onClick={() => action('pause', 'Paused: nobody replies automatically')}>Pause</Button>}
            {can('meetings:manage') && (
              <ConfirmButton size="sm" icon={<CalendarPlus className="size-3.5" />} title="Offer meeting times?" body="Free slots from the calendar are sent to the prospect as a numbered list. The meeting is booked only when they pick one." confirmLabel="Send times" onConfirm={() => action('propose-meeting', 'Meeting times are being sent')}>
                Offer times
              </ConfirmButton>
            )}
          </div>
        )}
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex-1 space-y-3 overflow-y-auto p-3 lg:p-4">
            {c.summary && <Notice tone="gray"><span className="font-medium">Earlier in this conversation: </span>{c.summary}</Notice>}
            {visible.some((m) => m.meta?.kind === 'first_outreach' && m.status === 'PENDING_APPROVAL') && <AutoSendCard />}
            {visible.map((m) => <MessageBubble key={m.id} m={m} conv={c} onDecided={openNext} />)}
            {unsent && <div className="xl:hidden"><WhyThisBusiness lead={c.lead} /></div>}
            <DevSimulate convId={c.id} />
            <div ref={bottom} />
          </div>
          {can('conversations:reply') && !unsent && <Composer conv={c} />}
        </div>

        <aside className="hidden w-72 shrink-0 space-y-3 overflow-y-auto border-l border-line p-3 xl:block">
          <Card title="Lead">
            <div className="flex flex-wrap gap-1.5">
              <Badge tone={tempTone(c.lead.temperature)}>{label(c.lead.temperature)}</Badge>
              <Badge>{label(c.lead.stage)}</Badge>
              {c.lead.aiPaused && <Badge tone="amber">AI paused for lead</Badge>}
            </div>
            {c.contact && (
              <div className="mt-3 space-y-1 text-xs text-fg-muted">
                <div>Consent: <span className="text-fg">{label(c.contact.consentStatus)}</span></div>
                {c.contact.email && <div>Email: <span className="text-fg">{label(c.contact.emailStatus)}</span></div>}
                {c.contact.timezone && <div>Time zone: <span className="text-fg">{c.contact.timezone}</span></div>}
              </div>
            )}
          </Card>
          <WhyThisBusiness lead={c.lead} />
          <Card title="What they told us">
            {c.lead.facts.length ? (
              <ul className="space-y-1.5 text-xs">
                {c.lead.facts.map((f) => (
                  <li key={f.id}><span className="text-fg-muted">{label(f.key)}:</span> {f.value}</li>
                ))}
              </ul>
            ) : (
              <div className="text-xs text-fg-muted">Nothing yet. What they say in their replies is listed here.</div>
            )}
          </Card>
          {c.followUps.length > 0 && (
            <Card title="Follow-ups">
              <ul className="space-y-1.5 text-xs">
                {c.followUps.map((f) => (
                  <li key={f.id} className="flex items-center justify-between gap-2">
                    <span>#{f.sequenceStep} · {f.status === 'SCHEDULED' ? ago(f.scheduledFor) : (f.skipReason ?? label(f.status))}</span>
                    <Badge tone={statusTone(f.status)}>{label(f.status)}</Badge>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </aside>
      </div>
    </div>
  );
}
