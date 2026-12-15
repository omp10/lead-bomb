'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button, Card, Checkbox, Field, Input, useToast } from './ui';
import { api, errorMessage } from '@/lib/api';

interface AlertsConfig {
  whatsappNumbers: string[];
  internationalNumbers: string[];
  whatsappTemplate: string | null;
  templateLanguage: string;
  handOnMinutes: number;
  morningReport: boolean;
  reportHour: number;
  reportTemplate: string | null;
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
  const [handOn, setHandOn] = useState('15');
  const [report, setReport] = useState(true);
  const [hour, setHour] = useState('8');
  const [reportTemplate, setReportTemplate] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!cfg) return;
    setNumbers(cfg.whatsappNumbers.join(', '));
    setIntl(cfg.internationalNumbers.join(', '));
    setTemplate(cfg.whatsappTemplate ?? '');
    setLang(cfg.templateLanguage);
    setHandOn(String(cfg.handOnMinutes));
    setReport(cfg.morningReport);
    setHour(String(cfg.reportHour));
    setReportTemplate(cfg.reportTemplate ?? '');
  }, [cfg]);
  if (!cfg) return null;
  const numbersOk = /^\d+$/.test(handOn) && Number(handOn) <= 240 && /^\d+$/.test(hour) && Number(hour) >= 5 && Number(hour) <= 12;

  const save = async () => {
    setBusy(true);
    try {
      await api.put('settings/alerts.config', { whatsappNumbers: parseNumbers(numbers), internationalNumbers: parseNumbers(intl), whatsappTemplate: template.trim() || null, templateLanguage: lang.trim() || 'en', handOnMinutes: Number(handOn), morningReport: report, reportHour: Number(hour), reportTemplate: reportTemplate.trim() || null });
      toast('Saved', 'ok');
      qc.invalidateQueries({ queryKey: ['settings'] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Team alerts and reports">
      <div className="space-y-3 text-sm">
        <p className="text-fg-muted">
          When a prospect says they want to buy (asks for a quotation, a start date, gives a budget) or a new enquiry arrives, the lead owner is alerted in the app at once. Add numbers here to also get a WhatsApp message. It uses an approved WhatsApp
          utility template with three values: company, what they said, link. Each person’s own number is set in Users.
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
        <Field label="Minutes before the next person is told" hint="When nobody responds to a lead that wants to buy, it moves to the next salesperson, between 8 am and 9 pm. 0 = never. At most 240.">
          <Input type="number" min={0} max={240} value={handOn} onChange={(e) => setHandOn(e.target.value)} />
        </Field>
        <Checkbox label="Morning report to each salesperson" checked={report} onChange={setReport} />
        {report && (
          <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
            <Field label="Hour" hint="5 to 12, their local time">
              <Input type="number" min={5} max={12} value={hour} onChange={(e) => setHour(e.target.value)} />
            </Field>
            <Field label="Report template name" hint="Approved template with three values: name, summary, link. Empty = in the app only.">
              <Input value={reportTemplate} onChange={(e) => setReportTemplate(e.target.value)} placeholder="morning_report" />
            </Field>
          </div>
        )}
        <Button variant="primary" loading={busy} disabled={!numbersOk} onClick={save}>Save</Button>
      </div>
    </Card>
  );
}
