'use client';

import NextLink from 'next/link';
import { usePathname as useNextPathname, useRouter as useNextRouter } from 'next/navigation';
import { type ComponentProps, useEffect, useMemo } from 'react';
import { type Desk, deskHref, splitDesk } from './desk';

/** Links, paths and navigation that stay on the side of the panel the person is on. Use these instead of next/link. */
export const useDesk = (): Desk => splitDesk(useNextPathname()).desk;

/** The page path without the side, e.g. "/leads" on both. */
export const usePathname = (): string => splitDesk(useNextPathname()).path;

export function Link({ href, ...rest }: Omit<ComponentProps<typeof NextLink>, 'href'> & { href: string }) {
  return <NextLink {...rest} href={deskHref(useDesk(), href)} />;
}

export function useRouter() {
  const router = useNextRouter();
  const desk = useDesk();
  return useMemo(
    () => ({
      push: (href: string) => router.push(deskHref(desk, href)),
      replace: (href: string) => router.replace(deskHref(desk, href)),
      refresh: () => router.refresh(),
      back: () => router.back(),
    }),
    [router, desk],
  );
}

/**
 * For pages opened by id, which an old link or an alert can open on the wrong side: moves to
 * the side the record belongs to. Returns true while moving, so the page shows nothing meanwhile.
 */
export function useRightDesk(desks: Desk[] | undefined): boolean {
  const desk = useDesk();
  const path = usePathname();
  const target = desks?.length && !desks.includes(desk) ? desks[0]! : null;
  useEffect(() => {
    // A full page load on purpose: nothing cached from one side is ever shown on the other.
    if (target) window.location.replace(deskHref(target, path) + window.location.search);
  }, [target, path]);
  return Boolean(target);
}
