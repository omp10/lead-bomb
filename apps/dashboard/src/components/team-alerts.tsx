'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button, Card, Field, Input, useToast } from './ui';
import { api, errorMessage } from '@/lib/api';

interface AlertsConfig {
  whatsappNumbers: string[];
  internationalNumbers: string[];
  whatsappTemplate: string | null;
  templateLanguage: string;
}

/** One number per comma or line; spaces and dashes inside a number are fine. */
const parseNumbers = (text: string) =>
  text
    .split(/[,;\n]+/)
    .map((n) => n.replace(/[^\d+]/g, ''))
    .filter(Boolean)
    .map((n) => (n.startsWith('+') ? n : n.length === 10 ? `+91${n}` : `+${n}`));

/** Who hears about ultra-hot leads and new enquiries on WhatsApp. In-app alerts are always on. */
export function TeamAlertsCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api.get<Record<string, unknown>>('settings') });
  const cfg = q.data?.['alerts.config'] as AlertsConfig | undefined;
  const [numbers, setNumbers] = useState('');
  const [intl, setIntl] = useState('');
  const [template, setTemplate] = useState('');
  const [lang, setLang] = useState('en');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!cfg) return;
    setNumbers(cfg.whatsappNumbers.join(', '));
    setIntl(cfg.internationalNumbers.join(', '));
    setTemplate(cfg.whatsappTemplate ?? '');
    setLang(cfg.templateLanguage);
  }, [cfg]);
  if (!cfg) return null;

  const save = async () => {
    setBusy(true);
    try {
      await api.put('settings/alerts.config', { whatsappNumbers: parseNumbers(numbers), internationalNumbers: parseNumbers(intl), whatsappTemplate: template.trim() || null, templateLanguage: lang.trim() || 'en' });
      toast('Saved', 'ok');
      qc.invalidateQueries({ queryKey: ['settings'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Team alerts on WhatsApp">
      <div className="space-y-3 text-sm">
        <p className="text-fg-muted">
          When a prospect says they want to buy (asks for a quotation, a start date, gives a budget) or a new enquiry arrives, the lead owner is alerted in the app at once. Add numbers here to also get a WhatsApp message. It uses an approved WhatsApp
          utility template with three values: company, what they said, link.
        </p>
        <Field label="Team numbers" hint="Comma separated. 10-digit numbers get +91.">
          <Input value={numbers} onChange={(e) => setNumbers(e.target.value)} placeholder="98765 43210, +91 91234 56789" />
        </Field>
        <Field label="International desk numbers" hint="For leads outside India. Empty = the team numbers above get these too.">
          <Input value={intl} onChange={(e) => setIntl(e.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
          <Field label="Template name" hint="Empty = in-app alerts only">
            <Input value={template} onChange={(e) => setTemplate(e.target.value)} placeholder="hot_lead_alert" />
          </Field>
          <Field label="Template language">
            <Input value={lang} onChange={(e) => setLang(e.target.value)} />
          </Field>
        </div>
        <Button variant="primary" loading={busy} onClick={save}>Save</Button>
      </div>
    </Card>
  );
}
