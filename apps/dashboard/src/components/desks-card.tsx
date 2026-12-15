'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Button, Card, Checkbox, useToast } from './ui';
import { api, errorMessage } from '@/lib/api';

type Desk = 'india' | 'international';
type Config = Record<Desk, { ownerIds: string[] }>;
interface Overview {
  config: Config;
  users: { id: string; name: string; isSalesRep: boolean; role: { name: string } }[];
  desks: Record<Desk, { open: number; unowned: number }>;
}
const NAME: Record<Desk, string> = { india: 'India desk', international: 'International desk' };

/** Who owns new leads. Each desk shares its leads between its owners, fewest open leads first. */
export function DesksCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['desks'], queryFn: () => api.get<Overview>('settings/desks/overview') });
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  const { config, users, desks } = q.data;

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    try {
      toast(await fn(), 'ok');
      qc.invalidateQueries({ queryKey: ['desks'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const toggle = (desk: Desk, id: string, on: boolean) =>
    run(async () => {
      const ownerIds = on ? [...config[desk].ownerIds, id] : config[desk].ownerIds.filter((x) => x !== id);
      await api.put('settings/desks.config', { ...config, [desk]: { ownerIds } });
      return 'Saved';
    });
  const unowned = (['india', 'international'] as const).filter((d) => config[d].ownerIds.length).reduce((n, d) => n + desks[d].unowned, 0);

  return (
    <Card title="Desks: who gets new leads">
      <p className="mb-3 text-sm text-fg-muted">
        Leads in India go to the India desk, leads abroad to the International desk. Each new lead goes to the desk owner with the fewest open leads, and only that person is alerted. With no owner ticked, leads stay unassigned and managers see them.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        {(['india', 'international'] as const).map((desk) => (
          <div key={desk} className="rounded-md border border-line p-3">
            <div className="mb-2 flex items-center justify-between text-sm font-medium">
              {NAME[desk]}
              <Badge tone={desks[desk].unowned ? 'amber' : 'gray'}>{desks[desk].open} open, {desks[desk].unowned} without owner</Badge>
            </div>
            <div className="space-y-1">
              {users.filter((u) => u.isSalesRep || config[desk].ownerIds.includes(u.id)).map((u) => (
                <Checkbox key={u.id} label={`${u.name} (${u.role.name})`} checked={config[desk].ownerIds.includes(u.id)} onChange={(v) => !busy && toggle(desk, u.id, v)} />
              ))}
            </div>
          </div>
        ))}
      </div>
      {unowned > 0 && (
        <Button
          className="mt-3"
          loading={busy}
          onClick={() =>
            run(async () => {
              const r = await api.post<{ india: number; international: number }>('settings/desks/assign');
              return `${r.india + r.international} leads assigned`;
            })
          }
        >
          Share out {unowned} leads without an owner
        </Button>
      )}
    </Card>
  );
}
