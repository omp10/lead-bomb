'use client';

import clsx from 'clsx';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { useCan } from '@/lib/session';

const TABS = [
  { href: '/settings/company', label: 'Company', perm: 'settings:manage' },
  { href: '/settings', label: 'General', perm: 'settings:manage' },
  { href: '/settings/integrations', label: 'Integrations', perm: 'integrations:manage' },
  { href: '/settings/compliance', label: 'Compliance', perm: 'compliance:manage' },
  { href: '/settings/users', label: 'Users', perm: 'users:read' },
  { href: '/settings/markets', label: 'Markets', perm: 'settings:manage' },
  { href: '/settings/appearance', label: 'My settings', perm: null },
];

export default function SettingsLayout({ children }: { children: ReactNode }) {
  const path = usePathname();
  const can = useCan();
  return (
    <>
      <nav className="mb-5 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line" aria-label="Settings">
        {TABS.filter((t) => !t.perm || can(t.perm)).map((t) => (
          <Link
            key={t.href}
            href={t.href}
            aria-current={path === t.href ? 'page' : undefined}
            className={clsx('-mb-px border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap', path === t.href ? 'border-accent text-fg' : 'border-transparent text-fg-muted hover:text-fg')}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {children}
    </>
  );
}
