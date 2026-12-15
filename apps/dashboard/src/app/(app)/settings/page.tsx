'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, ErrorBox, Notice, PageHeader, Spinner, useToast } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useCan } from '@/lib/session';

/** Plain-language help for each setting. Keys without an entry are still editable. */
const GROUPS: { title: string; keys: { key: string; help: string }[] }[] = [
  {
    title: 'Outreach and conversations',
    keys: [
      { key: 'outreach.policy', help: 'Approval rules, daily email cap, follow-up count and spacing, sending hours (sendWindow), opt-out phrases, sender name and address for the email footer, AI disclosure, and how many AI replies a thread may get per day.' },
      { key: 'meetings.config', help: 'Meeting length, how many slots to offer, notice period, buffer, working hours, calendar, title, reminder times and whether a person approves each booking.' },
    ],
  },
  {
    title: 'Budget and AI',
    keys: [
      { key: 'budget.global', help: 'Hard daily and monthly spending limits in USD across all AI and paid APIs, and the alert threshold (0–1). Work stops when a limit is reached.' },
      { key: 'ai.modelRouting', help: 'Which model each kind of task uses (background, standard, complex) and the embedding model. Claude models start with "anthropic:", Gemini with "gemini:"; OpenAI has no prefix. Each provider used needs its key on the server.' },
      { key: 'ai.modelPricing', help: 'USD per million tokens for each model, used to estimate costs. Check against each provider’s pricing page.' },
      { key: 'agents.limits', help: 'Safety limits per agent run: steps, tool calls, tokens, pages per site, timeouts and cache days.' },
    ],
  },
  {
    title: 'Discovery, research and scoring',
    keys: [
      { key: 'discovery.config', help: 'Search queries and results per run, candidate cap, minimum buying intent, blocked domains, research cache.' },
      { key: 'discovery.quotas', help: 'Monthly free-tier quotas and prices for Brave, Google Places and Hunter, so discovery stays inside them.' },
      { key: 'audit.config', help: 'Whether to audit automatically after research, pages and links checked, mobile throttling, screenshots.' },
      { key: 'qualification.config', help: 'Automatic qualification, minimum temperature and fit to qualify, which temperatures notify the team.' },
      { key: 'scoring.config', help: 'Signal weights and temperature thresholds used to score leads.' },
    ],
  },
];

function SettingEditor({ k, value, help }: { k: string; value: unknown; help: string }) {
  const original = JSON.stringify(value, null, 2);
  const [text, setText] = useState(original);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  let parseError: string | null = null;
  try {
    JSON.parse(text);
  } catch (e) {
    parseError = (e as Error).message;
  }
  const dirty = text !== original;
  return (
    <Card title={<code className="text-sm">{k}</code>}>
      <div id={k} className="scroll-mt-20" />
      <p className="mb-2 text-xs text-fg-muted">{help}</p>
      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        spellCheck={false}
        rows={Math.min(24, Math.max(4, text.split('\n').length))}
        className="w-full rounded-md border border-line bg-muted/40 p-2 font-mono text-xs text-fg focus:border-accent focus:outline-none"
        aria-label={`${k} value`}
      />
      {(parseError || error) && <div className="mt-1 text-xs text-red-600 dark:text-red-400">{parseError ? `Not valid JSON: ${parseError}` : error}</div>}
      <div className="mt-2 flex justify-end gap-2">
        {dirty && <Button size="sm" variant="ghost" onClick={() => setText(original)} disabled={busy}>Discard</Button>}
        <Button
          size="sm"
          variant="primary"
          disabled={!dirty || Boolean(parseError)}
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await api.put(`settings/${k}`, JSON.parse(text));
              toast(`${k} saved`);
              qc.invalidateQueries({ queryKey: ['settings'] });
            } catch (e) {
              setError(e instanceof ApiError ? e.message : errorMessage(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          Save
        </Button>
      </div>
    </Card>
  );
}

export default function SettingsPage() {
  const can = useCan();
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api.get<Record<string, unknown>>('settings'), enabled: can('settings:manage') });
  if (!can('settings:manage')) return <ErrorBox error={new Error('You do not have access to settings.')} />;
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const all = q.data!;
  const known = new Set(GROUPS.flatMap((g) => g.keys.map((x) => x.key)).concat('agents.control'));
  const other = Object.keys(all).filter((k) => !known.has(k));
  return (
    <>
      <PageHeader title="Settings" description="Every value is checked by the server before it is saved; invalid changes are refused with the reason. Changes apply within about 10 seconds." />
      <div className="mb-4"><Notice tone="gray">Emergency stop and per-agent pauses are on the Agents page.</Notice></div>
      <div className="space-y-6">
        {GROUPS.map((g) => (
          <section key={g.title} className="space-y-3">
            <h2 className="text-sm font-semibold text-fg-muted">{g.title}</h2>
            {g.keys.filter((x) => x.key in all).map((x) => <SettingEditor key={`${x.key}:${JSON.stringify(all[x.key])}`} k={x.key} value={all[x.key]} help={x.help} />)}
          </section>
        ))}
        {other.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-fg-muted">Other</h2>
            {other.map((k) => <SettingEditor key={`${k}:${JSON.stringify(all[k])}`} k={k} value={all[k]} help="" />)}
          </section>
        )}
      </div>
    </>
  );
}
