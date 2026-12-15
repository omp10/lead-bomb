'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, Checkbox, Dialog, ErrorBox, Field, Input, PageHeader, Select, Spinner, Table, useToast } from '@/components/ui';
import { DesksCard } from '@/components/desks-card';
import { api, errorMessage } from '@/lib/api';
import { ago } from '@/lib/format';
import { useCan, useMe } from '@/lib/session';

interface User { id: string; email: string; name: string; timezone: string; isSalesRep: boolean; phoneE164: string | null; isActive: boolean; lastLoginAt: string | null; role: { key: string; name: string } }
interface Role { key: string; name: string; description: string | null; permissions: { permission: { key: string } }[] }

function UserDialog({ user, roles, onClose }: { user: User | null; roles: Role[]; onClose: () => void }) {
  const isNew = !user;
  const [f, setF] = useState({ email: user?.email ?? '', name: user?.name ?? '', password: '', roleKey: user?.role.key ?? roles.find((r) => r.key === 'sales_rep')?.key ?? roles[0]?.key ?? '', timezone: user?.timezone ?? 'Asia/Kolkata', isSalesRep: user?.isSalesRep ?? true, phone: user?.phoneE164 ?? '', isActive: user?.isActive ?? true });
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMe();
  const isSelf = me.data?.id === user?.id;
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const pwOk = isNew ? f.password.length >= 12 : !f.password || f.password.length >= 12;
  const digits = f.phone.replace(/[^\d+]/g, '');
  const phoneE164 = !digits ? null : digits.startsWith('+') ? digits : digits.length === 10 ? `+91${digits}` : `+${digits}`;
  const save = async () => {
    setBusy(true);
    try {
      if (isNew) await api.post('users', { email: f.email.trim(), name: f.name.trim(), password: f.password, roleKey: f.roleKey, timezone: f.timezone, isSalesRep: f.isSalesRep, phoneE164 });
      else await api.patch(`users/${user.id}`, { name: f.name.trim(), roleKey: f.roleKey, timezone: f.timezone, isSalesRep: f.isSalesRep, phoneE164, ...(isSelf ? {} : { isActive: f.isActive }), ...(f.password ? { password: f.password } : {}) });
      toast(isNew ? 'User added' : 'Saved');
      qc.invalidateQueries({ queryKey: ['users'] });
      onClose();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const role = roles.find((r) => r.key === f.roleKey);
  return (
    <Dialog open onClose={() => !busy && onClose()} title={isNew ? 'Add user' : `Edit ${user.name}`} footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" loading={busy} disabled={!f.name.trim() || (isNew && !f.email.trim()) || !pwOk} onClick={save}>Save</Button></>}>
      <div className="space-y-3">
        {isNew && <Field label="Email"><Input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} autoComplete="off" /></Field>}
        <Field label="Name"><Input value={f.name} onChange={(e) => set('name', e.target.value)} maxLength={120} /></Field>
        <Field label={isNew ? 'Password' : 'New password'} hint={isNew ? 'At least 12 characters. Share it privately; they can change it later.' : 'Leave empty to keep the current password. Changing it signs them out everywhere.'}>
          <Input type="password" value={f.password} onChange={(e) => set('password', e.target.value)} autoComplete="new-password" />
        </Field>
        <Field label="WhatsApp number" hint="Gets alerts and the morning report, and can send commands like “take over”. Messages from this number are never treated as a prospect. 10 digits get +91.">
          <Input type="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} placeholder="98765 43210" autoComplete="off" />
        </Field>
        <Field label="Role" hint={role?.description ?? undefined}>
          <Select value={f.roleKey} onChange={(e) => set('roleKey', e.target.value)} options={roles.map((r) => ({ value: r.key, label: r.name }))} disabled={isSelf} />
        </Field>
        <Field label="Time zone"><Input value={f.timezone} onChange={(e) => set('timezone', e.target.value)} /></Field>
        <Checkbox label="Sales rep (can be assigned leads and meetings)" checked={f.isSalesRep} onChange={(v) => set('isSalesRep', v)} />
        {!isNew && !isSelf && <Checkbox label="Active (can sign in)" checked={f.isActive} onChange={(v) => set('isActive', v)} />}
      </div>
    </Dialog>
  );
}

export default function UsersPage() {
  const can = useCan();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api.get<User[]>('users'), enabled: can('users:read') });
  const roles = useQuery({ queryKey: ['users', 'roles'], queryFn: () => api.get<Role[]>('users/roles'), enabled: can('users:read') });
  const [editing, setEditing] = useState<User | null | undefined>(undefined);
  if (!can('users:read')) return <ErrorBox error={new Error('You do not have access to users.')} />;
  if (users.isLoading || roles.isLoading) return <Spinner />;
  if (users.error || roles.error) return <ErrorBox error={users.error ?? roles.error} onRetry={() => users.refetch()} />;
  return (
    <>
      <PageHeader title="Users" description="People who can sign in to this dashboard. Deactivate instead of deleting so history keeps their name." actions={can('users:manage') && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing(null)}>Add user</Button>} />
      <Card padded={false}>
        <Table>
          <thead><tr><th>Name</th><th>Role</th><th className="hidden md:table-cell">Last sign-in</th><th /></tr></thead>
          <tbody>
            {users.data!.map((u) => (
              <tr key={u.id} className={u.isActive ? '' : 'opacity-60'}>
                <td>
                  <div className="font-medium">{u.name}</div>
                  <div className="text-xs text-fg-muted">{u.email}{u.phoneE164 ? ` · ${u.phoneE164}` : ''}</div>
                </td>
                <td>
                  <div className="flex flex-wrap gap-1">
                    <Badge tone="violet">{u.role.name}</Badge>
                    {u.isSalesRep && <Badge>Sales rep</Badge>}
                    {!u.isActive && <Badge tone="red">Inactive</Badge>}
                  </div>
                </td>
                <td className="hidden text-fg-muted md:table-cell">{u.lastLoginAt ? ago(u.lastLoginAt) : 'Never'}</td>
                <td className="text-right">{can('users:manage') && <Button size="sm" variant="ghost" onClick={() => setEditing(u)}>Edit</Button>}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>
      {can('settings:manage') && <div className="mt-4"><DesksCard /></div>}
      {editing !== undefined && <UserDialog user={editing} roles={roles.data!} onClose={() => setEditing(undefined)} />}
    </>
  );
}
