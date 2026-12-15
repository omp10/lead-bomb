'use client';

import { useQuery } from '@tanstack/react-query';
import { Badge, Card, KeyValue } from './ui';
import { api } from '@/lib/api';
import { ago } from '@/lib/format';

interface Status {
  backup: { at: string; ok: boolean; step?: string; offsite?: boolean; encrypted?: boolean } | null;
  verify: { at: string; ok: boolean; leads?: number } | null;
}

/** Nightly backups, as reported by the server scripts. */
export function BackupCard() {
  const q = useQuery({ queryKey: ['backup-status'], queryFn: () => api.get<Status>('settings/backup/status') });
  if (!q.data) return null;
  const { backup, verify } = q.data;
  return (
    <Card title="Backups">
      <div className="space-y-3 text-sm">
        <p className="text-fg-muted">The database and files are saved every night. A copy on another provider is what survives losing this server.</p>
        <KeyValue
          items={[
            ['Last backup', backup ? <span key="b">{ago(backup.at)} <Badge tone={backup.ok ? 'green' : 'red'}>{backup.ok ? 'OK' : `Failed: ${backup.step ?? 'unknown'}`}</Badge></span> : 'None recorded yet'],
            ['Off-server copy', <Badge key="o" tone={backup?.offsite ? 'green' : 'amber'}>{backup?.offsite ? 'Encrypted and copied' : 'Not set up'}</Badge>],
            ['Last restore test', verify ? <span key="v">{ago(verify.at)} <Badge tone={verify.ok ? 'green' : 'red'}>{verify.ok ? `OK, ${verify.leads ?? 0} leads readable` : 'Failed'}</Badge></span> : 'Not run yet'],
          ]}
        />
      </div>
    </Card>
  );
}
