'use client';

import { useQuery } from '@tanstack/react-query';
import { Badge, Card, KeyValue, useToast } from './ui';
import { api } from '@/lib/api';
import { SOURCE_LABEL } from '@/lib/enquiries';
import { ago } from '@/lib/format';

interface Sources {
  indiamart: { pullConfigured: boolean; pushConfigured: boolean; pushUrl: string | null; lastPullAt: string | null; lastError: string | null; lastCount: number | null };
  webhook: { configured: boolean; url: string };
  instagram: { configured: boolean };
  last30Days: Record<string, number>;
}

const On = ({ on, yes = 'Connected', no = 'Not set up' }: { on: boolean; yes?: string; no?: string }) => <Badge tone={on ? 'green' : 'gray'}>{on ? yes : no}</Badge>;

/** Lead sources for Setup → Integrations. Keys are set on the server with the setup scripts, never here. */
export function LeadSourcesCard() {
  const toast = useToast();
  const q = useQuery({ queryKey: ['enquiry-sources'], queryFn: () => api.get<Sources>('enquiries/sources') });
  const s = q.data;
  if (!s) return null;
  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    toast('Copied', 'ok');
  };
  const counts = Object.entries(s.last30Days);
  return (
    <Card title="Lead sources">
      <div className="space-y-4 text-sm">
        <div>
          <div className="flex items-center gap-2 font-medium">IndiaMART Lead Manager <On on={s.indiamart.pullConfigured || s.indiamart.pushConfigured} /></div>
          <p className="text-fg-muted">Enquiries sent to our IndiaMART listing arrive here automatically (pulled every 10 minutes, or instantly with Push).</p>
          <KeyValue
            items={[
              ['Pull API key', <On key="p" on={s.indiamart.pullConfigured} yes="Set" />],
              ['Last pull', s.indiamart.lastPullAt ? `${ago(s.indiamart.lastPullAt)}${s.indiamart.lastCount != null ? `, ${s.indiamart.lastCount} new` : ''}` : 'Never'],
              ...(s.indiamart.lastError ? [['Last error', <span key="e" className="text-red-600 dark:text-red-400">{s.indiamart.lastError}</span>] as [string, React.ReactNode]] : []),
              [
                'Push address',
                s.indiamart.pushUrl ? (
                  <button key="u" className="text-left text-accent hover:underline" onClick={() => copy(s.indiamart.pushUrl!)}>Copy (paste it in Lead Manager → Push API)</button>
                ) : (
                  <On key="u" on={false} />
                ),
              ],
            ]}
          />
        </div>
        <div>
          <div className="flex items-center gap-2 font-medium">Justdial and Sulekha <Badge tone="blue">By email or paste</Badge></div>
          <p className="text-fg-muted">They have no public lead API. Their enquiry emails to the connected Gmail become leads automatically; an SMS can be pasted in Leads → Enquiries.</p>
        </div>
        <div>
          <div className="flex items-center gap-2 font-medium">Website forms and n8n <On on={s.webhook.configured} /></div>
          <p className="text-fg-muted">POST JSON with a bearer token to <button className="text-accent hover:underline" onClick={() => copy(s.webhook.url)}>{s.webhook.url}</button></p>
        </div>
        <div>
          <div className="flex items-center gap-2 font-medium">Instagram business profiles <On on={s.instagram.configured} /></div>
          <p className="text-fg-muted">Official Meta API only: reads the bio, website and followers of businesses whose Google listing or web result points to Instagram.</p>
        </div>
        {counts.length > 0 && (
          <div className="flex flex-wrap gap-2 border-t border-line pt-3">
            <span className="text-fg-muted">Last 30 days:</span>
            {counts.map(([k, n]) => (
              <Badge key={k}>{SOURCE_LABEL[k] ?? k}: {n}</Badge>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}
