'use client';

import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { useState } from 'react';
import { Badge, Card, Notice, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useCan } from '@/lib/session';

export interface WhatsAppProviders {
  selected: 'meta' | 'aisensy';
  meta: { configured: boolean; webhook: boolean; conversations: boolean };
  aisensy: { configured: boolean; webhook: boolean; conversations: boolean };
}

const OPTIONS = [
  {
    value: 'meta' as const,
    name: 'Meta Cloud API',
    blurb: 'Direct from Meta. Full AI conversations: templates, free-form replies in the 24-hour window, incoming messages and read receipts. No monthly fee.',
    setup: 'Server keys: WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN, WHATSAPP_GRAPH_API_VERSION, WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN.',
  },
  {
    value: 'aisensy' as const,
    name: 'AiSensy',
    blurb: 'Indian WhatsApp partner with its own dashboard. Its public API sends approved templates only: free-form AI replies and incoming messages need AiSensy’s Direct API, whose docs AiSensy shares with customers.',
    setup: 'Server key: AISENSY_API_KEY (AiSensy → Developer → API Campaign key). Templates are AiSensy API campaigns: put the campaign name in the WhatsApp template setting.',
  },
];

/** Admin switch between WhatsApp providers; the worker picks the change up within a minute. */
export function WhatsAppProviderCard({ providers }: { providers: WhatsAppProviders }) {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const canEdit = can('settings:manage');

  const choose = async (provider: 'meta' | 'aisensy') => {
    if (provider === providers.selected || !canEdit) return;
    setBusy(provider);
    try {
      await api.put('settings/channels.whatsapp', { provider });
      toast(`WhatsApp now uses ${provider === 'meta' ? 'Meta Cloud API' : 'AiSensy'} (applies within a minute)`);
      qc.invalidateQueries({ queryKey: ['integrations'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card title="WhatsApp provider" className="lg:col-span-2">
      <div role="radiogroup" aria-label="WhatsApp provider" className="grid gap-3 md:grid-cols-2">
        {OPTIONS.map((o) => {
          const p = providers[o.value];
          const selected = providers.selected === o.value;
          return (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={!canEdit || busy !== null}
              onClick={() => choose(o.value)}
              className={clsx('flex flex-col items-start gap-2 rounded-lg border p-3 text-left transition-colors disabled:cursor-default', selected ? 'border-accent bg-accent/5 ring-1 ring-accent' : 'border-line hover:bg-muted')}
            >
              <div className="flex w-full flex-wrap items-center gap-2">
                <span className="font-medium">{o.name}</span>
                {selected && <Badge tone="violet">In use</Badge>}
                <Badge tone={p.configured ? 'green' : 'gray'}>{p.configured ? 'Keys set' : 'No keys yet'}</Badge>
                <Badge tone={p.conversations ? 'green' : 'amber'}>{p.conversations ? 'AI conversations' : 'Templates only'}</Badge>
                {busy === o.value && <span className="text-xs text-fg-muted">Switching…</span>}
              </div>
              <p className="text-xs text-fg-muted">{o.blurb}</p>
              <p className="text-[11px] text-fg-muted">{o.setup}</p>
            </button>
          );
        })}
      </div>
      {providers.selected === 'aisensy' && (
        <div className="mt-3">
          <Notice>
            While AiSensy is selected, AI replies inside the 24-hour window fail with a clear error, and incoming WhatsApp messages do not reach the inbox. Opening templates to opted-in contacts still go out. Switch back to Meta for full conversations.
          </Notice>
        </div>
      )}
      <p className="mt-3 text-xs text-fg-muted">
        Either way, WhatsApp is only used with people who messaged first or opted in. One phone number can be connected to only one provider at a time.
      </p>
    </Card>
  );
}
