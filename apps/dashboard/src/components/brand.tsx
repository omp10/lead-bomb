import clsx from 'clsx';

/**
 * The Appzeto wordmark. Its dark outline and tagline disappear on the dark theme,
 * so there it sits on a small white plate.
 */
export function BrandLogo({ className }: { className?: string }) {
  return (
    <span className={clsx('inline-flex shrink-0 items-center dark:rounded-md dark:bg-white dark:px-1.5 dark:py-0.5', className)}>
      {/* eslint-disable-next-line @next/next/no-img-element -- static brand file, no optimisation needed */}
      <img src="/brand/appzeto-logo.png" alt="Appzeto" width={433} height={157} className="h-full w-auto" />
    </span>
  );
}
