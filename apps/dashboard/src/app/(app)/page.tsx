'use client';

import { useQuery } from '@tanstack/react-query';
import { CalendarDays, Flame, GraduationCap, Inbox, MessageSquare, Phone, Video } from 'lucide-react';
import { SOURCE_LABEL } from '@/lib/enquiries';
import Link from 'next/link';
import { useState } from 'react';
import { Badge, Card, Empty, ErrorBox, PageHeader, Spinner, Tabs } from '@/components/ui';
import { api } from '@/lib/api';
import { ago, fmtTime, fmtWeekdayDate } from '@/lib/format';
import { label } from '@/lib/labels';
import { useCan, useMe } from '@/lib/session';

interface Today {
  hotLeads: {
    id: string;
    ultraHotAt: string | null;
    ultraHotReason: string | null;
    temperature: string;
    totalScore: number | null;
    qualificationReason: string | null;
    lastContactedAt: string | null;
    company: { name: string; city: string | null; phone: string | null; country: string | null };
    campaign: { agent: { name: string } | null } | null;
    demoLinks: { opens: number; lastOpenedAt: string | null; asset: { title: string } }[];
    conversations: { id: string }[];
  }[];
  enquiries: { id: string; source: string; name: string | null; phone: string | null; product: string | null; city: string | null; createdAt: string; lead: { id: string; company: { name: string } } | null }[];
  meetings: { id: string; startsAt: string; meetLink: string | null; lead: { id: string; company: { name: string } } }[];
  approvals: { id: string; type: string; reason: string | null; createdAt: string; lead: { id: string; company: { name: string } } | null; message: { conversationId: string; body: string } | null }[];
  takenOver: number;
  agents: { id: string; key: string; name: string; enabledIndia: boolean; enabledInternational: boolean; found: number; sent: number; replies: number }[];
  teachOpen: number;
  examplesSuggested: number;
}

function agentLine(a: Today['agents'][number]) {
  if (!a.enabledIndia && !a.enabledInternational) return 'Switched off';
  const parts = [a.found ? `found ${a.found} lead${a.found === 1 ? '' : 's'}` : '', a.sent ? `sent ${a.sent} message${a.sent === 1 ? '' : 's'}` : '', a.replies ? `${a.replies} repl${a.replies === 1 ? 'y' : 'ies'}` : ''].filter(Boolean);
  return parts.length ? parts.join(', ').replace(/^./, (c) => c.toUpperCase()) : 'Nothing yet today';
}

/** Ultra-hot for 72 hours after the buying message. */
const isUltra = (at: string | null) => Boolean(at && Date.now() - new Date(at).getTime() < 72 * 3_600_000);

export default function TodayPage() {
  const me = useMe();
  const can = useCan();
  const [desk, setDesk] = useState<'all' | 'india' | 'international'>('all');
  const q = useQuery({ queryKey: ['today', desk], queryFn: () => api.get<Today>(desk === 'all' ? 'today' : `today?desk=${desk}`), refetchInterval: 60_000, placeholderData: (prev) => prev });
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const first = me.data?.name?.split(/\s+/)[0];

  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data!;
  const learn = d.teachOpen + d.examplesSuggested;

  return (
    <div className="space-y-4">
      <PageHeader title={`${hello}${first ? `, ${first}` : ''}`} description="What needs you today. The agents handle the rest." />
      <Tabs
        value={desk}
        onChange={setDesk}
        tabs={[
          { value: 'all', label: 'All' },
          { value: 'india', label: 'India desk' },
          { value: 'international', label: 'International desk' },
        ]}
      />

      {learn > 0 && can('knowledge:read') && (
        <Link href="/teach" className="flex items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/40 dark:hover:bg-amber-950/60">
          <GraduationCap className="size-5 text-amber-600" />
          <span className="flex-1">
            {d.teachOpen > 0 && <><strong>{d.teachOpen}</strong> question{d.teachOpen === 1 ? '' : 's'} the agents could not answer</>}
            {d.teachOpen > 0 && d.examplesSuggested > 0 && ' · '}
            {d.examplesSuggested > 0 && <><strong>{d.examplesSuggested}</strong> winning conversation{d.examplesSuggested === 1 ? '' : 's'} to approve as examples</>}
          </span>
          <span className="font-medium text-amber-700 dark:text-amber-300">Teach the agents →</span>
        </Link>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {d.enquiries.length > 0 && (
            <Card title={<span className="flex items-center gap-2"><Inbox className="size-4 text-emerald-600" /> New enquiries: call first</span>} padded={false} actions={<Link href="/enquiries" className="text-sm text-accent hover:underline">All enquiries</Link>}>
              <ul>
                {d.enquiries.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <Link href={e.lead ? `/leads/${e.lead.id}` : '/enquiries'} className="truncate font-medium hover:underline">{e.lead?.company.name ?? e.name ?? 'Enquiry'}</Link>
                        <Badge tone="green">{SOURCE_LABEL[e.source] ?? e.source}</Badge>
                      </div>
                      <div className="truncate text-xs text-fg-muted">{[e.product, e.city, ago(e.createdAt)].filter(Boolean).join(' · ')}</div>
                    </div>
                    {e.phone && (
                      <a href={`tel:${e.phone.replace(/[^\d+]/g, '')}`} className="inline-flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-xs font-medium text-accent-fg">
                        <Phone className="size-3.5" /> {e.phone}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card title={<span className="flex items-center gap-2"><Flame className="size-4 text-red-500" /> Call these now</span>} padded={false}>
            {d.hotLeads.length ? (
              <ul>
                {d.hotLeads.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <Link href={`/leads/${l.id}`} className="truncate font-medium hover:underline">{l.company.name}</Link>
                        <Badge tone={l.temperature === 'HOT' ? 'red' : 'amber'}>{label(l.temperature)}{l.totalScore != null ? ` ${l.totalScore}` : ''}</Badge>
                        {isUltra(l.ultraHotAt) && <Badge tone="red">🔥 Wants to buy</Badge>}
                      </div>
                      {isUltra(l.ultraHotAt) && l.ultraHotReason && <div className="truncate text-sm text-red-700 dark:text-red-300">“{l.ultraHotReason}” · {ago(l.ultraHotAt!)}</div>}
                      <div className="truncate text-xs text-fg-muted">
                        {[l.company.city, l.campaign?.agent?.name, l.demoLinks[0] ? `opened "${l.demoLinks[0].asset.title}" ${ago(l.demoLinks[0].lastOpenedAt)}` : null, l.qualificationReason].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    {l.conversations[0] && (
                      <Link href={`/inbox/${l.conversations[0].id}`} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs hover:bg-muted">
                        <MessageSquare className="size-3.5" /> Chat
                      </Link>
                    )}
                    {l.company.phone && (
                      <a href={`tel:${l.company.phone.replace(/[^\d+]/g, '')}`} className="inline-flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-xs font-medium text-accent-fg">
                        <Phone className="size-3.5" /> {l.company.phone}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="No hot leads right now">When a prospect replies with interest or keeps opening a demo, they show up here.</Empty>
            )}
          </Card>

          <Card title="Replies waiting for you" padded={false} actions={<Link href="/inbox" className="text-sm text-accent hover:underline">All conversations</Link>}>
            {d.approvals.length ? (
              <ul>
                {d.approvals.map((a) => (
                  <li key={a.id} className="border-b border-line last:border-0">
                    <Link href={a.message ? `/inbox/${a.message.conversationId}` : '/approvals'} className="block px-4 py-2.5 text-sm hover:bg-muted/50">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">{a.lead?.company.name ?? 'Message'}</span>
                        <span className="text-xs text-fg-muted">{label(a.type)} · {ago(a.createdAt)}</span>
                      </div>
                      {a.message && <div className="truncate text-xs text-fg-muted">{a.message.body.replace(/\s+/g, ' ').slice(0, 160)}</div>}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="Nothing waiting">Drafts that need your OK appear here.</Empty>
            )}
            {d.takenOver > 0 && <div className="border-t border-line px-4 py-2 text-xs text-fg-muted">{d.takenOver} conversation{d.takenOver === 1 ? ' is' : 's are'} with a person (taken over from the AI).</div>}
          </Card>
        </div>

        <div className="space-y-4">
          <Card title={<span className="flex items-center gap-2"><CalendarDays className="size-4" /> Meetings</span>} padded={false}>
            {d.meetings.length ? (
              <ul>
                {d.meetings.map((m) => (
                  <li key={m.id} className="flex items-center gap-2 border-b border-line px-4 py-2.5 text-sm last:border-0">
                    <div className="min-w-0 flex-1">
                      <Link href={`/meetings/${m.id}`} className="block truncate font-medium hover:underline">{m.lead.company.name}</Link>
                      <div className="text-xs text-fg-muted">{fmtWeekdayDate(m.startsAt)} · {fmtTime(m.startsAt)}</div>
                    </div>
                    {m.meetLink && (
                      <a href={m.meetLink} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
                        <Video className="size-3.5" /> Join
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="No meetings in the next 24 hours" />
            )}
          </Card>

          <Card title="Agents today" padded={false} actions={<Link href="/sales-agents" className="text-sm text-accent hover:underline">Manage</Link>}>
            <ul>
              {d.agents.map((a) => (
                <li key={a.id} className="border-b border-line px-4 py-2 text-sm last:border-0">
                  <div className="font-medium">{a.name}</div>
                  <div className="text-xs text-fg-muted">{agentLine(a)}</div>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
