'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, ConfirmButton, Field, Input, useToast } from './ui';
import { api, errorMessage } from '@/lib/api';
import { ago } from '@/lib/format';

interface Keys { url: string; keys: { id: string; name: string; createdAt: string; lastUsedAt: string | null }[] }

/** Personal, read-only access for Claude: "who are today's hot food leads in Indore?" */
export function ClaudeAccessCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['access-keys'], queryFn: () => api.get<Keys>('access-keys') });
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  if (!q.data) return null;
  const refresh = () => qc.invalidateQueries({ queryKey: ['access-keys'] });
  const command = created ? `claude mcp add --transport http sales-engine ${q.data.url} --header "Authorization: Bearer ${created}"` : '';

  const create = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ key: string }>('access-keys', { name: name.trim() });
      setCreated(r.key);
      setName('');
      refresh();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Ask Claude about your leads">
      <div className="space-y-3 text-sm">
        <p className="text-fg-muted">
          Connect Claude Code and ask things like “who are today’s hot food leads in Indore?”. Claude sees only the leads you can see, and can only read: it cannot send or change anything. The answers, including contact details, are processed by your
          Claude account.
        </p>
        {q.data.keys.map((k) => (
          <div key={k.id} className="flex items-center justify-between gap-3 border-b border-line pb-2">
            <div>
              <div className="font-medium">{k.name}</div>
              <div className="text-xs text-fg-muted">{k.lastUsedAt ? `Last used ${ago(k.lastUsedAt)}` : 'Not used yet'}</div>
            </div>
            <ConfirmButton danger title="Remove this key?" body="Claude loses access with this key at once." confirmLabel="Remove" onConfirm={async () => {
              try {
                await api.del(`access-keys/${k.id}`);
                refresh();
              } catch (e) {
                toast(errorMessage(e), 'error');
                throw e;
              }
            }}>
              Remove
            </ConfirmButton>
          </div>
        ))}
        {created ? (
          <div className="space-y-2">
            <p className="font-medium">Copy this now: the key is shown only once.</p>
            <pre className="overflow-x-auto rounded-md border border-line p-3 text-xs whitespace-pre-wrap break-all">{command}</pre>
            <div className="flex gap-2">
              <Button variant="primary" onClick={() => navigator.clipboard.writeText(command).then(() => toast('Copied'), () => toast('Select the text and copy it', 'error'))}>Copy command</Button>
              <Button onClick={() => setCreated(null)}>Done</Button>
            </div>
            <p className="text-xs text-fg-muted">Run it in a terminal where Claude Code is installed. Keep the key private.</p>
          </div>
        ) : (
          <div className="flex items-end gap-2">
            <Field label="New key" hint="For example: my laptop">
              <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Button className="mb-5" loading={busy} disabled={!name.trim()} onClick={create}>Create key</Button>
          </div>
        )}
      </div>
    </Card>
  );
}
