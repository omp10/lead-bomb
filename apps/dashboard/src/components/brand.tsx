'use client';

import clsx from 'clsx';
import { useBranding } from '@/lib/branding';

/**
 * The company's logo, or its name when there is none. Logos are usually drawn for white
 * paper, so on the dark theme they sit on a small white plate.
 */
export function BrandLogo({ className }: { className?: string }) {
  const { name, logoUrl } = useBranding();
  if (!logoUrl) {
    return (
      <span className={clsx('inline-flex max-w-44 items-center', className)}>
        <span className="truncate text-lg font-bold">{name}</span>
      </span>
    );
  }
  return (
    <span className={clsx('inline-flex shrink-0 items-center dark:rounded-md dark:bg-white dark:px-1.5 dark:py-0.5', className)}>
      {/* eslint-disable-next-line @next/next/no-img-element -- small brand file, no optimisation needed */}
      <img src={logoUrl} alt={name} className="h-full w-auto max-w-44 object-contain" />
    </span>
  );
}
