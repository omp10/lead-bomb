'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button, Card, ErrorBox, Field, Input, LinkButton, PageHeader, Spinner, Textarea, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useRouter } from '@/lib/nav';

interface Company {
  profile: { name: string; about: string; website: string | null; basedIn: string; logoUrl: string | null; competitors: string[] };
  sender: { senderName: string; companyLegalName: string; companyAddress: string; aiDisclosure: string };
}

/** Who the agents sell for: used in every prompt, email, report and on the sign-in page. */
export default function CompanyPage() {
  const qc = useQueryClient();
  const router = useRouter();
  const toast = useToast();
  const q = useQuery({ queryKey: ['company'], queryFn: () => api.get<Company>('company') });
  const [f, setF] = useState<Company | null>(null);
  const [rivals, setRivals] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Unsaved text stays when only the logo changed.
  useEffect(() => {
    if (q.data) setF((cur) => (cur ? { ...cur, profile: { ...cur.profile, logoUrl: q.data.profile.logoUrl } } : q.data));
  }, [q.data]);
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!f) return <Spinner />;
  const p = (k: 'name' | 'about' | 'website', v: string) => setF({ ...f, profile: { ...f.profile, [k]: v } });
  const s = (k: keyof Company['sender'], v: string) => setF({ ...f, sender: { ...f.sender, [k]: v } });

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      toast(done, 'ok');
      await qc.invalidateQueries({ queryKey: ['company'] });
      qc.invalidateQueries({ queryKey: ['settings'] });
      router.refresh();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    const { name, about, website, basedIn } = f.profile;
    const competitors = rivals === null ? f.profile.competitors : [...new Set(rivals.split(/[\n,]/).map((x) => x.trim()).filter(Boolean))];
    return run(() => api.put('company', { profile: { name, about, basedIn, competitors, website: website?.trim() || null }, sender: f.sender }), 'Saved. The agents use it within seconds.');
  };
  const upload = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 300 * 1024) return toast('Use an image under 300 KB', 'error');
    const body = new FormData();
    body.append('file', file);
    void run(() => api.post('company/logo', body), 'Logo saved. The header updates within a minute.');
  };

  return (
    <>
      <PageHeader title="Company" description="Who the agents sell for. Every message, report and prompt uses this." />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Your company">
          <div className="space-y-3">
            <Field label="Company name">
              <Input value={f.profile.name} maxLength={60} onChange={(e) => p('name', e.target.value)} />
            </Field>
            <Field label="What the company is" hint={`Finish the sentence: "${f.profile.name || 'We'} is ..."`}>
              <Textarea rows={3} maxLength={600} value={f.profile.about} onChange={(e) => p('about', e.target.value)} placeholder="an interior design studio for homes and offices" />
            </Field>
            <Field label="Website" hint="The only site the agents may link to.">
              <Input value={f.profile.website ?? ''} onChange={(e) => p('website', e.target.value)} placeholder="https://…" />
            </Field>
            <Field label="Competitors" hint="Business types that sell what you sell, separated by commas. They are never searched for and never become leads.">
              <Textarea rows={4} value={rivals ?? f.profile.competitors.join(', ')} onChange={(e) => setRivals(e.target.value)} placeholder="interior designer, architect" />
            </Field>
            <div className="space-y-1">
              <div className="text-sm font-medium">Logo</div>
              <div className="flex flex-wrap items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element -- small brand file */}
                {f.profile.logoUrl && <img src={f.profile.logoUrl} alt="Current logo" className="h-10 w-auto rounded bg-white p-1" />}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  disabled={busy}
                  className="text-sm"
                  aria-label="Choose a logo"
                  onChange={(e) => {
                    upload(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                {f.profile.logoUrl && (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => api.del('company/logo'), 'Logo removed')}>
                    Remove
                  </Button>
                )}
              </div>
              <p className="text-xs text-fg-muted">PNG, JPEG or WebP, under 300 KB. Without one, the name is shown.</p>
            </div>
          </div>
        </Card>
        <Card title="Who emails come from">
          <div className="space-y-3">
            <Field label="Sender name">
              <Input value={f.sender.senderName} maxLength={80} onChange={(e) => s('senderName', e.target.value)} />
            </Field>
            <Field label="Legal company name" hint="Shown at the foot of every email.">
              <Input value={f.sender.companyLegalName} onChange={(e) => s('companyLegalName', e.target.value)} />
            </Field>
            <Field label="Postal address" hint="Anti-spam laws in several countries need a real address.">
              <Input value={f.sender.companyAddress} onChange={(e) => s('companyAddress', e.target.value)} />
            </Field>
            <Field label="AI notice" hint="Added to every email the AI writes.">
              <Textarea rows={2} value={f.sender.aiDisclosure} onChange={(e) => s('aiDisclosure', e.target.value)} />
            </Field>
          </div>
        </Card>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button variant="primary" loading={busy} onClick={save}>
          Save
        </Button>
        <LinkButton href="/offerings">Products and services</LinkButton>
        <LinkButton href="/sales-agents">Sales agents</LinkButton>
        <LinkButton href="/knowledge">Approved knowledge</LinkButton>
      </div>
    </>
  );
}
