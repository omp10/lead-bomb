'use client';

import clsx from 'clsx';
import { Monitor, Moon, Sun } from 'lucide-react';
import { ClaudeAccessCard } from '@/components/claude-access';
import { Card } from '@/components/ui';
import { type ThemeChoice, useTheme } from '@/lib/theme';

const OPTIONS: { value: ThemeChoice; label: string; hint: string; icon: typeof Sun }[] = [
  { value: 'light', label: 'Light', hint: 'Always light', icon: Sun },
  { value: 'dark', label: 'Dark', hint: 'Always dark', icon: Moon },
  { value: 'system', label: 'System', hint: 'Follows your computer or phone', icon: Monitor },
];

export default function AppearancePage() {
  const { choice, setTheme } = useTheme();
  return (
    <div className="max-w-2xl space-y-4">
      <div>
        <h1 className="text-lg font-semibold">My settings</h1>
        <p className="text-sm text-fg-muted">These apply to you only.</p>
      </div>
      <Card title="Theme">
        <p className="mb-3 text-sm text-fg-muted">Saved in this browser. The sun and moon button in the top bar switches it too.</p>
        <div role="radiogroup" aria-label="Theme" className="grid gap-3 sm:grid-cols-3">
          {OPTIONS.map((o) => {
            const Icon = o.icon;
            const selected = choice === o.value;
            return (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => setTheme(o.value)}
                className={clsx(
                  'flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors',
                  selected ? 'border-accent bg-accent/10 ring-1 ring-accent' : 'border-line hover:bg-muted',
                )}
              >
                <Icon className={clsx('size-5', selected ? 'text-accent' : 'text-fg-muted')} />
                <span className="text-sm font-medium">{o.label}</span>
                <span className="text-xs text-fg-muted">{o.hint}</span>
              </button>
            );
          })}
        </div>
      </Card>
      <ClaudeAccessCard />
    </div>
  );
}
