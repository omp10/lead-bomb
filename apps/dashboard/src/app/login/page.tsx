'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Button, ErrorBox, Field, Input } from '@/components/ui';

/** Only same-site paths are allowed after sign-in (no open redirect). */
const safeNext = (n: string | null) => (n && n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/\\') ? n : '/');

function LoginForm() {
  const params = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const r = await fetch('/bff/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-az-csrf': '1' }, body: JSON.stringify({ email, password }) });
          if (!r.ok) {
            const body = (await r.json().catch(() => ({}))) as { message?: string };
            throw new Error(r.status === 401 ? 'Email or password is incorrect.' : (body.message ?? 'Sign-in failed'));
          }
          window.location.href = safeNext(params.get('next'));
        } catch (err) {
          setError(err as Error);
          setBusy(false);
        }
      }}
    >
      <Field label="Email">
        <Input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
      </Field>
      <Field label="Password">
        <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      {error && <ErrorBox error={error} />}
      <Button type="submit" variant="primary" className="w-full" loading={busy}>
        Sign in
      </Button>
    </form>
  );
}

export default function LoginPage() {
  return (
    <main className="grid min-h-dvh place-items-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-2">
          <span className="grid size-8 place-items-center rounded-md bg-accent text-sm font-bold text-accent-fg">AZ</span>
          <div>
            <div className="text-base font-semibold">Appzeto AI</div>
            <div className="text-xs text-fg-muted">Sales console</div>
          </div>
        </div>
        <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h1 className="mb-4 text-lg font-semibold">Sign in</h1>
          <Suspense>
            <LoginForm />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
