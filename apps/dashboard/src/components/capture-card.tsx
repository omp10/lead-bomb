'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import qrcode from 'qrcode-generator';
import { useEffect, useMemo, useState } from 'react';
import { Button, Card, Checkbox, Field, Input, Notice, useToast } from './ui';
import { api, errorMessage } from '@/lib/api';

interface Capture {
  whatsappNumber: string | null;
  greeting: string;
  contactForm: boolean;
  referralForm: boolean;
  referralReward: string | null;
  newChatsBecomeLeads: boolean;
  webChat: boolean;
  dailyFormLimit: number;
}
interface Urls { chat: string; contact: string; refer: string; widget: string; webchat: string }

/** A printable QR code as SVG text, with the quiet border scanners need. */
function qrSvg(text: string) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let path = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) path += `M${c + 4} ${r + 4}h1v1h-1z`;
  const size = n + 8;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="1024" height="1024" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${size}v${size}H0z"/><path d="${path}"/></svg>`;
}

/** Ways for buyers to reach us first: website button, QR code, enquiry form, referral form. */
export function CaptureCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<Record<string, unknown>>('settings') });
  const sources = useQuery({ queryKey: ['enquiry-sources'], queryFn: () => api.get<{ capture: Urls }>('enquiries/sources') });
  const saved = settings.data?.['capture.config'] as Capture | undefined;
  const [d, setD] = useState<Capture | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (saved) setD(saved);
  }, [saved]);
  const urls = sources.data?.capture;
  const svg = useMemo(() => (urls ? qrSvg(urls.chat) : ''), [urls]);
  if (!d || !urls || !saved) return null;
  const set = <K extends keyof Capture>(k: K, v: Capture[K]) => setD((x) => (x ? { ...x, [k]: v } : x));
  const snippet = `<script src="${urls.widget}" async></script>`;
  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    toast('Copied', 'ok');
  };
  const save = async () => {
    setBusy(true);
    try {
      await api.put('settings/capture.config', { ...d, whatsappNumber: d.whatsappNumber?.replace(/[\s-]/g, '') || null, referralReward: d.referralReward?.trim() || null });
      toast('Saved', 'ok');
      qc.invalidateQueries({ queryKey: ['settings'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const working = Boolean(saved.whatsappNumber || saved.contactForm || saved.webChat);

  return (
    <Card title="Chat button, QR code and forms">
      <div className="space-y-4 text-sm">
        <p className="text-fg-muted">Let buyers contact you first. Every chat and form becomes a lead, and the owner is told at once.</p>
        {!saved.whatsappNumber && saved.contactForm && !saved.webChat && <Notice tone="gray">No WhatsApp number yet, so the button and QR code open your enquiry form. Add the number later and printed codes keep working.</Notice>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="WhatsApp number" hint="Use the number connected to this engine. Chats to any other number are not answered here.">
            <Input value={d.whatsappNumber ?? ''} onChange={(e) => set('whatsappNumber', e.target.value)} placeholder="+919876543210" />
          </Field>
          <Field label="Message typed for the visitor">
            <Input value={d.greeting} maxLength={200} onChange={(e) => set('greeting', e.target.value)} />
          </Field>
          <Field label="Referral reward" hint="Shown on the referral form. Empty = no promise." className="sm:col-span-2">
            <Input value={d.referralReward ?? ''} maxLength={200} onChange={(e) => set('referralReward', e.target.value)} placeholder="Get ₹5,000 when your friend’s project starts" />
          </Field>
        </div>
        <div className="flex flex-col gap-2">
          <Checkbox label="New WhatsApp chats become leads and get an answer" checked={d.newChatsBecomeLeads} onChange={(v) => set('newChatsBecomeLeads', v)} />
          <Checkbox label="Website button opens a chat window where the AI answers" checked={d.webChat} onChange={(v) => set('webChat', v)} />
          {d.webChat && <p className="pl-6 text-fg-muted">Needs the AI key: without it, every reply waits for a person. Visitors give a name and a phone number or email before they chat.</p>}
          <Checkbox label="Enquiry form is open" checked={d.contactForm} onChange={(v) => set('contactForm', v)} />
          <Checkbox label="Referral form is open" checked={d.referralForm} onChange={(v) => set('referralForm', v)} />
        </div>
        <Button variant="primary" loading={busy} onClick={save}>Save</Button>

        {working && (
          <div className="flex flex-wrap gap-4 border-t border-line pt-4">
            {/* eslint-disable-next-line @next/next/no-img-element -- generated here, nothing to optimise */}
            <img src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`} alt="QR code that opens your chat" className="size-36 rounded border border-line bg-white" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="font-medium">QR code</div>
              <p className="text-fg-muted">For cards, brochures and your office door. Scan it once before printing.</p>
              <a className="inline-block text-accent hover:underline" download="chat-qr-code.svg" href={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`}>Download for print (SVG)</a>
              <div><button className="text-accent hover:underline" onClick={() => copy(urls.chat)}>Copy the chat link</button></div>
            </div>
          </div>
        )}
        {working && (
          <div className="space-y-1">
            <div className="font-medium">Button for your website</div>
            <p className="text-fg-muted">Paste this line before {'</body>'} on your site.</p>
            <code className="block rounded bg-muted p-2 text-xs break-all">{snippet}</code>
            <button className="text-accent hover:underline" onClick={() => copy(snippet)}>Copy</button>
          </div>
        )}
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {saved.webChat && <a className="text-accent hover:underline" href={urls.webchat} target="_blank" rel="noreferrer">Open the chat window</a>}
          {saved.contactForm && <a className="text-accent hover:underline" href={urls.contact} target="_blank" rel="noreferrer">Open the enquiry form</a>}
          {saved.referralForm && <a className="text-accent hover:underline" href={urls.refer} target="_blank" rel="noreferrer">Open the referral form</a>}
        </div>
      </div>
    </Card>
  );
}
