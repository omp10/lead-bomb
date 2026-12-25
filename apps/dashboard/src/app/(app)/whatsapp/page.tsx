'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ErrorBox, LinkButton, Notice, PageHeader, Spinner, Stat, Tabs } from '@/components/ui';
import { Campaigns } from '@/components/whatsapp/campaigns';
import { Limits } from '@/components/whatsapp/limits';
import { People } from '@/components/whatsapp/people';
import { Templates } from '@/components/whatsapp/templates';
import type { Overview } from '@/components/whatsapp/types';
import { api } from '@/lib/api';
import { Link, useDesk } from '@/lib/nav';
import { useCan } from '@/lib/session';
import { pct } from '@/lib/whatsapp';

export default function WhatsAppPage() {
  const [tab, setTab] = useState<'campaigns' | 'people' | 'templates' | 'limits'>('campaigns');
  const desk = useDesk();
  const can = useCan();
  const q = useQuery({ queryKey: ['whatsapp', 'overview', desk], queryFn: () => api.get<Overview>('whatsapp/overview'), refetchInterval: 30_000 });
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const o = q.data;
  const s = o.last30Days;
  return (
    <div className="space-y-4">
      <PageHeader
        title="WhatsApp"
        description="Write first to people who agreed to it. When they answer, the AI carries on the chat in English, Hindi or Hinglish."
        actions={<LinkButton href="/inbox?channel=WHATSAPP">Open WhatsApp chats</LinkButton>}
      />
      <Connection o={o} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="People who agreed" value={o.optedIn} hint="Can be messaged first" />
        <Stat label="Messages sent" value={s.sent} hint={`Last 30 days${s.failed ? `, ${s.failed} failed` : ''}`} />
        <Stat label="Delivered" value={pct(s.delivered, s.sent)} hint={`${s.delivered} messages`} />
        <Stat label="Read" value={pct(s.read, s.sent)} hint={`${s.read} messages`} />
        <Stat label="Chats with a reply" value={s.chatsWithReply} hint={s.stopped ? `${s.stopped} asked to stop` : 'Last 30 days'} />
      </div>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'campaigns', label: 'Campaigns' },
          { value: 'people', label: 'People who agreed' },
          { value: 'templates', label: 'Templates' },
          ...(can('settings:manage') ? [{ value: 'limits' as const, label: 'Limits' }] : []),
        ]}
      />
      {tab === 'campaigns' && <Campaigns o={o} onNeedPeople={() => setTab('people')} onNeedTemplates={() => setTab('templates')} />}
      {tab === 'people' && <People o={o} />}
      {tab === 'templates' && <Templates o={o} />}
      {tab === 'limits' && <Limits o={o} />}
    </div>
  );
}

function Connection({ o }: { o: Overview }) {
  if (o.testMode) return <Notice tone="amber">Test mode: messages are recorded here but nobody receives them.</Notice>;
  if (!o.connected)
    return (
      <Notice tone="amber">
        WhatsApp is not connected, so nothing can be sent. Choose Meta, WATI or AiSensy in <Link href="/settings/integrations" className="underline">Setup → Integrations</Link>.
      </Notice>
    );
  if (!o.chats) return <Notice tone="amber">{o.providerName} only sends templates. Answers do not arrive here and the AI cannot chat. Use Meta or WATI for full conversations.</Notice>;
  if (!o.receives) return <Notice tone="red">{o.providerName} can send, but answers will not arrive: its webhook is not set up yet. See Setup → Integrations.</Notice>;
  return null;
}
