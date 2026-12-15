'use client';

import { useQuery } from '@tanstack/react-query';
import { CalendarDays, Video } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge, Card, Empty, ErrorBox, MockBadge, PageHeader, Spinner, Tabs } from '@/components/ui';
import { api, qs } from '@/lib/api';
import { fmtTime, fmtWeekdayDate } from '@/lib/format';
import { label, statusTone } from '@/lib/labels';
import { isMockMeeting } from '@/lib/meetings';
import { Link } from '@/lib/nav';

interface MeetingRow {
  id: string;
  status: string;
  title: string;
  startsAt: string;
  endsAt: string;
  prospectTimezone: string | null;
  meetLink: string | null;
  calendarEventId: string | null;
  cancelledReason: string | null;
  lead: { id: string; stage: string; temperature: string; company: { name: string } };
  contact: { fullName: string | null; email: string | null } | null;
  organizer: { id: string; name: string } | null;
}

export default function MeetingsPage() {
  const [tab, setTab] = useState<'upcoming' | 'past' | 'cancelled'>('upcoming');
  // Fixed per tab switch so the query key stays stable between renders.
  const now = useMemo(() => new Date().toISOString(), [tab]);
  const params = tab === 'upcoming' ? { from: now, limit: 100 } : tab === 'past' ? { to: now, limit: 100 } : { status: 'CANCELLED', limit: 100 };
  const q = useQuery({ queryKey: ['meetings', tab, now], queryFn: () => api.get<MeetingRow[]>(`meetings${qs(params)}`) });
  const rows = (q.data ?? []).filter((m) => (tab === 'cancelled' ? true : m.status !== 'CANCELLED'));
  const list = tab === 'past' ? [...rows].reverse() : rows;

  // Group by day for an agenda view.
  const groups = new Map<string, MeetingRow[]>();
  for (const m of list) {
    const k = fmtWeekdayDate(m.startsAt);
    groups.set(k, [...(groups.get(k) ?? []), m]);
  }

  return (
    <>
      <PageHeader title="Meetings" description="Booked only after the prospect picks one of the offered times. Times shown in your time zone." />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'upcoming', label: 'Upcoming' }, { value: 'past', label: 'Past' }, { value: 'cancelled', label: 'Cancelled' }]} />
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !list.length ? (
        <Card><Empty title="No meetings" icon={<CalendarDays className="size-8" />}>When a prospect asks for a call, the AI offers free slots and books the one they choose.</Empty></Card>
      ) : (
        <div className="space-y-4">
          {[...groups.entries()].map(([day, items]) => (
            <Card key={day} title={day} padded={false}>
              <ul>
                {items.map((m) => (
                  <li key={m.id} className="border-b border-line last:border-0">
                    <Link href={`/meetings/${m.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-muted/50">
                      <div className="w-24 text-sm font-medium tabular-nums">{fmtTime(m.startsAt)}–{fmtTime(m.endsAt)}</div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium">{m.lead.company.name}</div>
                        <div className="truncate text-xs text-fg-muted">{m.contact?.fullName ?? m.contact?.email ?? '—'}{m.organizer ? ` · with ${m.organizer.name}` : ''}</div>
                      </div>
                      {isMockMeeting(m) && <MockBadge what="Mock calendar" />}
                      {m.meetLink && !isMockMeeting(m) && <Video className="size-4 text-emerald-500" aria-label="Has a Meet link" />}
                      <Badge tone={statusTone(m.status)}>{label(m.status)}</Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
