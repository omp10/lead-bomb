'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Card, Checkbox, Empty, ErrorBox, Spinner, useToast } from './ui';
import { api, errorMessage } from '@/lib/api';
import { DEMO_KIND_LABEL } from '@/lib/demos';
import { useCan } from '@/lib/session';

interface Variant {
  id: string;
  kind: 'SEND_TIME' | 'DEMO';
  status: 'ACTIVE' | 'WINNER' | 'RETIRED';
  group: { market?: string; agent?: string; offerings?: string; demoKind?: string };
  label: string;
  sent: number;
  wins: number;
  meetings: number;
}
type Config = { sendTimes: boolean; demos: boolean };
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '–');
const country = (code = '') => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
};
const groupName = (v: Variant) =>
  v.kind === 'SEND_TIME' ? `First emails, ${country(v.group.market)}` : `${(v.group.agent ?? 'any').replace('_', ' ')} agent: ${DEMO_KIND_LABEL[v.group.demoKind as keyof typeof DEMO_KIND_LABEL] ?? v.group.demoKind}${v.group.offerings === 'any' ? '' : ` (${v.group.offerings})`}`;

/** Send-time and demo tests, beside the opener tests on the Teach page. */
export function AbTests() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['ab-tests'], queryFn: () => api.get<Variant[]>('tests') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<Record<string, unknown>>('settings'), enabled: can('settings:manage') });
  const cfg = settings.data?.['tests.config'] as Config | undefined;
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const save = async (next: Config) => {
    try {
      await api.put('settings/tests.config', next);
      qc.invalidateQueries({ queryKey: ['settings'] });
      toast('Saved', 'ok');
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  const groups = new Map<string, Variant[]>();
  for (const v of q.data ?? []) groups.set(`${v.kind}|${groupName(v)}`, [...(groups.get(`${v.kind}|${groupName(v)}`) ?? []), v]);
  return (
    <div className="space-y-3">
      <Card>
        <div className="space-y-2 text-sm">
          <p className="text-fg-muted">
            Every Monday a clear winner is kept and the next option is tried: at least 30 each, and a real difference, not luck. Send times compare replies. Demos compare how many prospects open them.
          </p>
          {cfg && (
            <>
              <Checkbox label="Test send times (a first email may wait up to a day for its two-hour slot, even after you approve it)" checked={cfg.sendTimes} onChange={(v) => save({ ...cfg, sendTimes: v })} />
              <Checkbox label="Test demos (when two videos, web demos or brochures show the same product, each prospect gets one)" checked={cfg.demos} onChange={(v) => save({ ...cfg, demos: v })} />
            </>
          )}
        </div>
      </Card>
      {groups.size === 0 ? (
        <Card>
          <Empty title="No results yet">Send-time tests start with the first emails. Demo tests start once two similar demos are added for the same product.</Empty>
        </Card>
      ) : (
        [...groups.entries()].map(([key, vs]) => (
          <Card key={key} title={<span className="inline-block first-letter:capitalize">{groupName(vs[0]!)}</span>} padded={false}>
            <ul>
              {vs.map((v) => (
                <li key={v.id} className={`flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 text-sm last:border-0 ${v.status === 'RETIRED' ? 'opacity-50' : ''}`}>
                  <Badge tone={v.status === 'WINNER' ? 'green' : v.status === 'ACTIVE' ? 'blue' : 'gray'}>{v.status === 'WINNER' ? 'Winner' : v.status === 'ACTIVE' ? 'Testing' : 'Retired'}</Badge>
                  <span className="min-w-0 flex-1">{v.label}</span>
                  <span className="text-xs whitespace-nowrap text-fg-muted tabular-nums">
                    {v.sent} sent · {pct(v.wins, v.sent)} {v.kind === 'DEMO' ? 'opened' : 'replied'} · {v.meetings} meeting{v.meetings === 1 ? '' : 's'}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        ))
      )}
    </div>
  );
}
