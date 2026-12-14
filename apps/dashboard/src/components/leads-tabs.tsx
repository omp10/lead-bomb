'use client';

import clsx from 'clsx';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

/** One Leads screen: the India list, the International desk and the call list are filters of it. */
const TABS = [
  { href: '/leads', label: 'All leads' },
  { href: '/international', label: 'International desk' },
  { href: '/enquiries', label: 'Enquiries' },
  { href: '/calls', label: 'Call list' },
];

export function LeadsTabs() {
  const path = usePathname();
  return (
    <div className="mb-4 flex gap-1 border-b border-line" role="tablist">
      {TABS.map((t) => {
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
