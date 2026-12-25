'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect } from 'react';
import { Badge, Button, Card, ConfirmButton, ErrorBox, KeyValue, Notice, PageHeader, Spinner, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { ago } from '@/lib/format';
import { label } from '@/lib/labels';
import { useCan } from '@/lib/session';
import { type WhatsAppProviders, WhatsAppProviderCard } from '@/components/whatsapp-provider';
import { LeadSourcesCard } from '@/components/lead-sources';
import { CaptureCard } from '@/components/capture-card';
import { EventsCard } from '@/components/events-card';
import { TeamAlertsCard } from '@/components/team-alerts';
import { BackupCard } from '@/components/backup-card';
import { useRouter } from '@/lib/nav';

interface Integrations {
  whatsappProviders?: WhatsAppProviders;
  credentials: { id: string; provider: string; label: string | null; status: string; publicInfo: { email?: string } | null; scopes: string[]; updatedAt: string }[];
  channels: { mockMode: boolean; mailbox: string | null; email: string; whatsapp: string; whatsappWebhook: boolean; googleOAuthConfigured: boolean; calendar: string };
}

const tone = (v: string) => (v === 'mock' ? 'amber' : v.startsWith('not') || v.startsWith('reconnect') ? 'red' : 'green');

function IntegrationsInner() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const router = useRouter();
  const sp = useSearchParams();
  const q = useQuery({ queryKey: ['integrations'], queryFn: () => api.get<Integrations>('integrations'), enabled: can('integrations:manage') });

  const result = sp.get('google');
  useEffect(() => {
    if (!result) return;
    if (result === 'connected') toast('Google account connected');
    else toast(`Google connection failed${sp.get('reason') ? `: ${sp.get('reason')}` : ''}`, 'error');
    router.replace('/settings/integrations');
  }, [result, sp, toast, router]);

  if (!can('integrations:manage')) return <ErrorBox error={new Error('You do not have access to integrations.')} />;
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const { credentials, channels, whatsappProviders } = q.data!;
  const google = credentials.find((c) => c.provider === 'GOOGLE_WORKSPACE');

  return (
    <>
      <PageHeader title="Integrations" description="Credentials are encrypted at rest. API keys for the AI, Google sign-in, search and WhatsApp are set on the server, not here." />
      {channels.mockMode && <div className="mb-4"><Notice>Channels are in mock mode (CHANNELS_MOCK=true): nothing is really sent or booked, and every such item is labelled “Mock” in the dashboard.</Notice></div>}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Channels in use">
          <KeyValue
            items={[
              ['Email', <Badge key="e" tone={tone(channels.email)}>{channels.email === 'mailbox' ? channels.mailbox : label(channels.email)}</Badge>],
              ['Calendar', <Badge key="c" tone={tone(channels.calendar)}>{label(channels.calendar)}</Badge>],
              ['WhatsApp', <Badge key="w" tone={tone(channels.whatsapp)}>{label(channels.whatsapp)}</Badge>],
              ['WhatsApp webhook', <Badge key="h" tone={channels.whatsappWebhook ? 'green' : 'gray'}>{channels.whatsappWebhook ? 'Configured' : 'Not configured'}</Badge>],
            ]}
          />
        </Card>
        <Card title="Google Workspace (Gmail and Calendar)">
          {!channels.googleOAuthConfigured ? (
            <Notice tone="gray">Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server to connect a Google account.</Notice>
          ) : google && google.status === 'CONNECTED' ? (
            <div className="space-y-3">
              <KeyValue
                items={[
                  ['Account', google.publicInfo?.email ?? google.label],
                  ['Status', <Badge key="s" tone="green">Connected</Badge>],
                  ['Permissions', google.scopes.map((s) => s.replace('https://www.googleapis.com/auth/', '')).join(', ')],
                  ['Updated', ago(google.updatedAt)],
                ]}
              />
              <div className="flex gap-2">
                <Button onClick={() => connect()}>Reconnect</Button>
                <ConfirmButton danger title="Disconnect Google?" body="Emails and calendar bookings stop until you connect again. The stored tokens are deleted." confirmLabel="Disconnect" onConfirm={async () => {
                  try {
                    await api.del('integrations/google');
                    toast('Disconnected');
                    qc.invalidateQueries({ queryKey: ['integrations'] });
                  } catch (e) {
                    toast(errorMessage(e), 'error');
                    throw e;
                  }
                }}>
                  Disconnect
                </ConfirmButton>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-fg-muted">Connect the sales mailbox. Google asks you to approve sending email and managing calendar events; you can revoke it any time.</p>
              {google && <Badge tone="red">{label(google.status)}</Badge>}
              <div><Button variant="primary" onClick={() => connect()}>Connect Google</Button></div>
            </div>
          )}
        </Card>
        {whatsappProviders && <WhatsAppProviderCard providers={whatsappProviders} />}
        <CaptureCard />
        <LeadSourcesCard />
        <TeamAlertsCard />
        <EventsCard />
        <BackupCard />
      </div>
    </>
  );

  async function connect() {
    try {
      const { url } = await api.post<{ url: string }>('integrations/google/connect');
      if (!url.startsWith('https://accounts.google.com/')) throw new Error('Unexpected sign-in address');
      window.location.assign(url);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }
}

export default function IntegrationsPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <IntegrationsInner />
    </Suspense>
  );
}
