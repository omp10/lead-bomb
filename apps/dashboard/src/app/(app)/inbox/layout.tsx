'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Globe, Mail, MessageCircle } from 'lucide-react';
import { useParams, useSearchParams } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { Badge, Button, Empty, ErrorBox, Select, Spinner } from '@/components/ui';
import { api, qs } from '@/lib/api';
import { ago } from '@/lib/format';
import { label, statusTone, tempTone } from '@/lib/labels';
import { Link } from '@/lib/nav';

interface ConversationRow {
  id: string;
  channel: 'EMAIL' | 'WHATSAPP' | 'WEBCHAT';
  status: string;
  mode: 'AI' | 'HUMAN' | 'PAUSED';
  subject: string | null;
  lastMessageAt: string | null;
  lastInboundAt: string | null;
  lead: { id: string; stage: string; temperature: string; company: { name: string } };
  contact: { fullName: string | null; email: string | null; phoneE164: string | null } | null;
  humanOwner: { id: string; name: string } | null;
  lastMessage: { direction: string; authorType: string; body: string; status: string; createdAt: string } | null;
  pendingApprovals: number;
}

export default function InboxLayout({ children }: { children: ReactNode }) {
  const params = useParams<{ id?: string }>();
  const sp = useSearchParams();
  const [channel, setChannel] = useState(() => (['EMAIL', 'WHATSAPP', 'WEBCHAT'].includes(sp.get('channel') ?? '') ? sp.get('channel')! : ''));
  const [mode, setMode] = useState('');
  const [status, setStatus] = useState('');
  const [mine, setMine] = useState(false);
  const [toApprove, setToApprove] = useState(false);

  const q = useInfiniteQuery({
    queryKey: ['conversations', { channel, mode, status, mine, toApprove }],
    queryFn: ({ pageParam }) => api.get<{ items: ConversationRow[]; nextCursor: string | null }>(`conversations${qs({ channel, mode, status, mine: mine ? 'true' : undefined, toApprove: toApprove ? 'true' : undefined, cursor: pageParam })}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="-mx-3 -my-5 flex h-[calc(100dvh-3rem)] lg:-mx-6">
      <div className={clsx('flex w-full flex-col border-r border-line bg-surface md:w-80 md:shrink-0 xl:w-96', params.id && 'hidden md:flex')}>
        <div className="space-y-2 border-b border-line p-3">
          <h1 className="text-base font-semibold">Inbox</h1>
          <div className="grid grid-cols-2 gap-1.5">
            <Select aria-label="Channel" value={channel} onChange={(e) => setChannel(e.target.value)} options={[{ value: '', label: 'All channels' }, { value: 'EMAIL', label: 'Email' }, { value: 'WHATSAPP', label: 'WhatsApp' }, { value: 'WEBCHAT', label: 'Website chat' }]} className="h-8 text-xs" />
            <Select aria-label="Handled by" value={mode} onChange={(e) => setMode(e.target.value)} options={[{ value: '', label: 'AI + people' }, { value: 'AI', label: 'AI' }, { value: 'HUMAN', label: 'Person' }, { value: 'PAUSED', label: 'Paused' }]} className="h-8 text-xs" />
            <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} options={[{ value: '', label: 'Any status' }, { value: 'OPEN', label: 'Open' }, { value: 'WAITING_PROSPECT', label: 'Waiting' }, { value: 'CLOSED', label: 'Closed' }]} className="col-span-2 h-8 text-xs" />
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={toApprove} onChange={(e) => setToApprove(e.target.checked)} /> To approve
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only mine
            </label>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">
          {q.isLoading ? (
            <Spinner />
          ) : q.error ? (
            <div className="p-3"><ErrorBox error={q.error} onRetry={() => q.refetch()} /></div>
          ) : !rows.length ? (
            <Empty title="No conversations">Conversations start when a first email is sent or a prospect writes in.</Empty>
          ) : (
            <ul>
              {rows.map((c) => {
                const awaiting = c.lastInboundAt && c.lastMessageAt && c.lastInboundAt >= c.lastMessageAt && c.status !== 'CLOSED';
                return (
                  <li key={c.id}>
                    <Link
                      href={`/inbox/${c.id}`}
                      className={clsx('block border-b border-line px-3 py-2.5 hover:bg-muted/60', params.id === c.id && 'bg-muted')}
                    >
                      <div className="flex items-center gap-2">
                        {c.channel === 'WHATSAPP' ? <MessageCircle className="size-3.5 text-emerald-500" aria-label="WhatsApp" /> : c.channel === 'WEBCHAT' ? <Globe className="size-3.5 text-sky-500" aria-label="Website chat" /> : <Mail className="size-3.5 text-fg-muted" aria-label="Email" />}
                        <span className={clsx('flex-1 truncate text-sm', awaiting ? 'font-semibold' : 'font-medium')}>{c.lead.company.name}</span>
                        <span className="text-[11px] text-fg-subtle">{ago(c.lastMessageAt ?? c.lastMessage?.createdAt)}</span>
                      </div>
                      <div className="mt-0.5 truncate text-xs text-fg-muted">
                        {c.lastMessage ? `${c.lastMessage.direction === 'INBOUND' ? '' : c.lastMessage.authorType === 'HUMAN' ? 'You: ' : 'AI: '}${c.lastMessage.body.replace(/\s+/g, ' ').slice(0, 120)}` : c.subject}
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {awaiting && <Badge tone="amber">Needs reply</Badge>}
                        {c.pendingApprovals > 0 && <Badge tone="amber">{c.pendingApprovals} to approve</Badge>}
                        {c.mode !== 'AI' && <Badge tone={statusTone(c.mode)}>{c.mode === 'HUMAN' ? `Person${c.humanOwner ? `: ${c.humanOwner.name}` : ''}` : 'Paused'}</Badge>}
                        {c.status === 'CLOSED' && <Badge>Closed</Badge>}
                        <Badge tone={tempTone(c.lead.temperature)}>{label(c.lead.temperature)}</Badge>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {q.hasNextPage && (
            <div className="p-3">
              <Button className="w-full" size="sm" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                Load more
              </Button>
            </div>
          )}
        </div>
      </div>
      <div className={clsx('min-w-0 flex-1 bg-bg', !params.id && 'hidden md:block')}>{children}</div>
    </div>
  );
}
