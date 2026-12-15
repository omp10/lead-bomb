'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Video } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { Badge, Button, Card, Checkbox, Dialog, ErrorBox, Field, Input, KeyValue, LinkButton, MockBadge, Notice, PageHeader, Select, Spinner, Textarea, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { fmtDateTime, fmtTime, fmtWeekdayDate } from '@/lib/format';
import { label, statusTone, tempTone } from '@/lib/labels';
import { useCan } from '@/lib/session';
import { isMockMeeting } from '@/lib/meetings';
import type { Desk } from '@/lib/desk';
import { Link, useRightDesk } from '@/lib/nav';

interface Meeting {
  /** The sides of the panel this belongs to. */
  desks: Desk[];
  id: string;
  status: string;
  title: string;
  startsAt: string;
  endsAt: string;
  prospectTimezone: string | null;
  meetLink: string | null;
  calendarEventId: string | null;
  briefing: string | null;
  cancelledReason: string | null;
  createdAt: string;
  updatedAt: string;
  lead: { id: string; stage: string; temperature: string; totalScore: number | null; company: { name: string; website: string | null } };
  contact: { fullName: string | null; email: string | null; title: string | null; phoneE164: string | null } | null;
  organizer: { id: string; name: string; email: string } | null;
}

const prospectTime = (d: string, tz: string | null) =>
  tz ? new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZoneName: 'short' }).format(new Date(d)) : '—';

export default function MeetingPage() {
  const { id } = useParams<{ id: string }>();
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['meeting', id], queryFn: () => api.get<Meeting>(`meetings/${id}`) });
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [notify, setNotify] = useState(true);
  const [outcomeOpen, setOutcomeOpen] = useState(false);
  const [outcome, setOutcome] = useState<'COMPLETED' | 'NO_SHOW'>('COMPLETED');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const moving = useRightDesk(q.data?.desks);
  if (q.isLoading || moving) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const m = q.data!;
  const active = ['CONFIRMED', 'RESCHEDULED'].includes(m.status);
  const started = new Date(m.startsAt).getTime() <= Date.now();
  const mock = isMockMeeting(m);
  const refresh = () => qc.invalidateQueries({ predicate: (x) => ['meeting', 'meetings', 'overview', 'lead'].includes(String(x.queryKey[0])) });

  const run = async (fn: () => Promise<unknown>, ok: string, close: () => void) => {
    setBusy(true);
    try {
      await fn();
      toast(ok);
      close();
      refresh();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-2">{m.lead.company.name} <Badge tone={statusTone(m.status)}>{label(m.status)}</Badge>{mock && <MockBadge what="Mock calendar" />}</span>}
        description={`${fmtWeekdayDate(m.startsAt)}, ${fmtTime(m.startsAt)}–${fmtTime(m.endsAt)}`}
        actions={
          <>
            {m.meetLink && active && !mock && <LinkButton href={m.meetLink} external variant="primary" icon={<Video className="size-4" />}>Join Meet</LinkButton>}
            {can('meetings:manage') && active && started && <Button onClick={() => setOutcomeOpen(true)}>Record outcome</Button>}
            {can('meetings:manage') && (active || m.status === 'PROPOSED') && <Button variant="danger" onClick={() => setCancelOpen(true)}>Cancel meeting</Button>}
          </>
        }
      />
      {mock && <div className="mb-4"><Notice>Booked on the mock calendar: no real calendar event or Meet link exists. Connect Google in Settings → Integrations for real bookings.</Notice></div>}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card
            title="Briefing"
            actions={can('meetings:manage') && (
              <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={() => run(() => api.post(`meetings/${id}/briefing`), 'Regenerating the briefing', () => undefined)} disabled={busy}>
                Regenerate
              </Button>
            )}
          >
            {m.briefing ? <div className="prose-msg text-sm">{m.briefing}</div> : <div className="text-sm text-fg-muted">Being prepared. It appears here when ready.</div>}
          </Card>
        </div>
        <div className="space-y-4">
          <Card title="Details">
            <KeyValue
              items={[
                ['Lead', <Link key="l" href={`/leads/${m.lead.id}`} className="text-accent hover:underline">{m.lead.company.name}</Link>],
                ['Temperature', <Badge key="t" tone={tempTone(m.lead.temperature)}>{label(m.lead.temperature)}{m.lead.totalScore != null ? ` · ${m.lead.totalScore}` : ''}</Badge>],
                ['With', m.contact ? `${m.contact.fullName ?? ''}${m.contact.title ? `, ${m.contact.title}` : ''} ${m.contact.email ?? m.contact.phoneE164 ?? ''}`.trim() : '—'],
                ['Their time', prospectTime(m.startsAt, m.prospectTimezone)],
                ['Organizer', m.organizer?.name ?? 'Unassigned'],
                ['Meet link', m.meetLink ? (mock ? <span key="ml" className="text-fg-muted">mock link</span> : <a key="ml" href={m.meetLink} target="_blank" rel="noopener noreferrer" className="break-all text-accent hover:underline">{m.meetLink}</a>) : '—'],
                ['Booked', fmtDateTime(m.createdAt)],
                ...(m.cancelledReason ? [['Cancelled because', m.cancelledReason] as [string, string]] : []),
              ]}
            />
          </Card>
        </div>
      </div>

      <Dialog
        open={cancelOpen}
        onClose={() => !busy && setCancelOpen(false)}
        title="Cancel this meeting?"
        footer={
          <>
            <Button onClick={() => setCancelOpen(false)} disabled={busy}>Keep it</Button>
            <Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={() => run(() => api.post(`meetings/${id}/cancel`, { reason: reason.trim(), notifyProspect: notify }), 'Meeting cancelled', () => setCancelOpen(false))}>
              Cancel meeting
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Reason (internal)">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="e.g. Rep unavailable" />
          </Field>
          <Checkbox label="Tell the prospect (calendar cancellation + a short message)" checked={notify} onChange={setNotify} />
        </div>
      </Dialog>

      <Dialog
        open={outcomeOpen}
        onClose={() => !busy && setOutcomeOpen(false)}
        title="How did it go?"
        footer={
          <>
            <Button onClick={() => setOutcomeOpen(false)} disabled={busy}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => run(() => api.post(`meetings/${id}/outcome`, { status: outcome, ...(note.trim() ? { note: note.trim() } : {}) }), 'Outcome saved', () => setOutcomeOpen(false))}>
              Save
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Outcome">
            <Select value={outcome} onChange={(e) => setOutcome(e.target.value as typeof outcome)} options={[{ value: 'COMPLETED', label: 'Meeting happened' }, { value: 'NO_SHOW', label: 'Prospect did not show up' }]} />
          </Field>
          <Field label="Notes (saved on the lead)">
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
          </Field>
        </div>
      </Dialog>
    </>
  );
}
