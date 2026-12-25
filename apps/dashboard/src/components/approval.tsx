'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import { useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { useDesk } from '@/lib/nav';
import type { AutoSend } from './auto-send';
import { Badge, Button, Field, Input, Notice, Textarea, useToast } from './ui';

export interface ApprovalLike {
  id: string;
  type: string;
  reason: string | null;
  payload?: Record<string, unknown> | null;
  message?: { id: string; body: string; conversation?: { id: string; channel?: string; subject: string | null } | null } | null;
}

const MOCK = /\[MOCK/i;

/**
 * Review a held draft: edit the text (and subject for first emails), then approve or reject.
 * Meeting approvals have no text: the prospect already picked the slot, a person approves the booking.
 */
export function ApprovalEditor({ approval, onDone }: { approval: ApprovalLike; onDone?: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const isMeeting = approval.type === 'MEETING';
  const original = approval.message?.body ?? '';
  const originalSubject = approval.message?.conversation?.subject ?? '';
  const [body, setBody] = useState(original);
  const [subject, setSubject] = useState(originalSubject);
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const showSubject = approval.type === 'FIRST_OUTREACH' && approval.message?.conversation?.channel !== 'WHATSAPP';
  // Approving an email that cannot leave yet would only make it fail.
  const isEmail = !isMeeting && approval.message?.conversation?.channel === 'EMAIL';
  const desk = useDesk();
  const sending = useQuery({ queryKey: ['auto-send', desk], queryFn: () => api.get<AutoSend>('settings/auto-send'), enabled: isEmail });
  const noMailbox = isEmail && sending.data?.emailConnected === false;
  const hasMock = !isMeeting && (MOCK.test(body) || (showSubject && MOCK.test(subject)));

  const done = (msg: string) => {
    toast(msg);
    qc.invalidateQueries({ predicate: (q) => ['approvals', 'conversation', 'conversations', 'overview', 'meetings'].includes(String(q.queryKey[0])) });
    onDone?.();
  };

  const approve = async () => {
    setBusy('approve');
    try {
      await api.post(`approvals/${approval.id}/approve`, {
        ...(!isMeeting && body.trim() !== original.trim() ? { body: body.trim() } : {}),
        ...(showSubject && subject.trim() && subject.trim() !== originalSubject ? { subject: subject.trim() } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      done(isMeeting ? 'Approved: booking the meeting' : 'Approved: the message is being sent');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };
  const reject = async () => {
    setBusy('reject');
    try {
      await api.post(`approvals/${approval.id}/reject`, { note: note.trim() });
      done('Rejected');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  const p = approval.payload ?? {};
  return (
    <div className="space-y-3">
      {approval.reason && <div className="text-xs text-fg-muted">Why it was held: <span className="text-fg">{approval.reason}</span></div>}
      {isMeeting ? (
        <div className="space-y-1 text-sm">
          <div>
            <span className="text-fg-muted">Slot picked by the prospect:</span> <span className="font-medium">{String(p.slot ?? '—')}</span>
            {p.move ? <Badge tone="blue">moves the existing meeting</Badge> : null}
          </div>
          {typeof p.prospectSaid === 'string' && <blockquote className="border-l-2 border-line pl-3 text-fg-muted italic">“{p.prospectSaid}”</blockquote>}
        </div>
      ) : (
        <>
          {showSubject && (
            <Field label="Subject">
              <Input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
            </Field>
          )}
          <Field label="Message" hint={body !== original ? 'Edited: your version will be sent.' : 'Edit before approving if needed.'}>
            <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={6} className="field-sizing-content max-h-[60vh]" maxLength={5000} />
          </Field>
          {hasMock && <Notice>This draft was written by the mock AI. Rewrite it and remove the [MOCK] label before it can be approved.</Notice>}
        </>
      )}
      {noMailbox && <Notice>Email is not connected, so this email cannot be sent yet. Connect it in Setup, Integrations.</Notice>}
      <Field label={rejecting ? 'Reason for rejecting (required)' : 'Note (optional)'}>
        <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder={rejecting ? 'e.g. Wrong product for this lead' : ''} />
      </Field>
      <div className="flex flex-wrap justify-end gap-2">
        {rejecting ? (
          <>
            <Button size="sm" onClick={() => setRejecting(false)} disabled={busy !== null}>Back</Button>
            <Button size="sm" variant="danger" icon={<X className="size-3.5" />} loading={busy === 'reject'} disabled={note.trim().length < 3} onClick={reject}>
              Reject
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" icon={<X className="size-3.5" />} onClick={() => setRejecting(true)} disabled={busy !== null}>
              Reject…
            </Button>
            <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} loading={busy === 'approve'} disabled={hasMock || noMailbox || (!isMeeting && !body.trim())} onClick={approve}>
              {isMeeting ? 'Approve booking' : body !== original ? 'Approve edited version' : 'Approve and send'}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
