'use client';

import clsx from 'clsx';
import { Link, useDesk, usePathname } from '@/lib/nav';

/** One Leads screen; "By country" only means something on the International side. */
const TABS = [
  { href: '/leads', label: 'All leads' },
  { href: '/countries', label: 'By country' },
  { href: '/enquiries', label: 'Enquiries' },
  { href: '/calls', label: 'Call list' },
];

export function LeadsTabs() {
  const path = usePathname();
  const desk = useDesk();
  return (
    <div className="mb-4 flex gap-1 border-b border-line" role="tablist">
      {TABS.filter((t) => desk === 'international' || t.href !== '/countries').map((t) => {
        const active = path === t.href;
        return (
          <Link
            key={t.href}
            href={t.href}
            role="tab"
            aria-selected={active}
            className={clsx('-mb-px border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap', active ? 'border-accent text-fg' : 'border-transparent text-fg-muted hover:text-fg')}
          >
            {t.label}
          </Link>
        );
      })}
    </div>
  );
}
