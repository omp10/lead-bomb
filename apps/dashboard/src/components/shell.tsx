'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  Activity, Bell, Bot, BookOpen, Building2, CalendarDays, Globe2, CheckCheck, ClipboardCheck, Inbox, LayoutDashboard, LogOut, Megaphone,
  Menu, Moon, Package, Phone, PlayCircle, Settings, ShieldAlert, Sun, Users, Wallet, X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { ago } from '@/lib/format';
import { LiveProvider, useApplyUserTimeZone, useCan, useLive, useMe } from '@/lib/session';
import { Button, ConfirmButton, Spinner, useToast } from './ui';
import { useTheme } from '@/lib/theme';
import { BrandLogo } from './brand';

type NavItem = { href: string; label: string; icon: ReactNode; perm?: string; badge?: 'approvals' };
const NAV: { title?: string; items: NavItem[] }[] = [
  {
    items: [
      { href: '/', label: 'Overview', icon: <LayoutDashboard className="size-4" />, perm: 'leads:read' },
      { href: '/inbox', label: 'Inbox', icon: <Inbox className="size-4" />, perm: 'conversations:read' },
      { href: '/approvals', label: 'Approvals', icon: <ClipboardCheck className="size-4" />, perm: 'approvals:decide', badge: 'approvals' },
      { href: '/meetings', label: 'Meetings', icon: <CalendarDays className="size-4" />, perm: 'leads:read' },
    ],
  },
  {
    title: 'Pipeline',
    items: [
      { href: '/sales-agents', label: 'Sales agents', icon: <Bot className="size-4" />, perm: 'campaigns:read' },
      { href: '/leads', label: 'Leads', icon: <Building2 className="size-4" />, perm: 'leads:read' },
      { href: '/international', label: 'International', icon: <Globe2 className="size-4" />, perm: 'leads:read' },
      { href: '/calls', label: 'Call list', icon: <Phone className="size-4" />, perm: 'leads:read' },
      { href: '/campaigns', label: 'Campaigns', icon: <Megaphone className="size-4" />, perm: 'campaigns:read' },
    ],
  },
  {
    title: 'Content',
    items: [
      { href: '/offerings', label: 'Catalogue', icon: <Package className="size-4" />, perm: 'offerings:read' },
      { href: '/demos', label: 'Demos and portfolio', icon: <PlayCircle className="size-4" />, perm: 'offerings:read' },
      { href: '/knowledge', label: 'Knowledge base', icon: <BookOpen className="size-4" />, perm: 'knowledge:read' },
    ],
  },
  {
    title: 'Operations',
    items: [
      { href: '/agents', label: 'Engine status', icon: <Activity className="size-4" />, perm: 'agents:read' },
      { href: '/usage', label: 'Usage & costs', icon: <Wallet className="size-4" />, perm: 'usage:read' },
      { href: '/settings', label: 'Settings', icon: <Settings className="size-4" />, perm: 'settings:manage' },
      { href: '/settings/users', label: 'Users', icon: <Users className="size-4" />, perm: 'users:read' },
    ],
  },
];

const isActive = (path: string, href: string) => (href === '/' ? path === '/' : href === '/settings' ? path === '/settings' || (path.startsWith('/settings/') && !path.startsWith('/settings/users')) : path.startsWith(href));

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const path = usePathname();
  const can = useCan();
  const live = useLive();
  return (
    <nav className="flex h-full flex-col gap-4 overflow-y-auto px-3 py-4" aria-label="Main">
      <Link href="/" className="flex items-center gap-2 px-2" onClick={onNavigate}>
        <BrandLogo className="h-8" />
        <span className="rounded bg-accent px-1.5 py-0.5 text-[11px] font-bold tracking-wide text-accent-fg">AI</span>
      </Link>
      {NAV.map((group, i) => {
        const items = group.items.filter((it) => !it.perm || can(it.perm));
        if (!items.length) return null;
        return (
          <div key={i}>
            {group.title && <div className="mb-1 px-2 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">{group.title}</div>}
            <ul className="space-y-0.5">
              {items.map((it) => (
                <li key={it.href}>
                  <Link
                    href={it.href}
                    onClick={onNavigate}
                    aria-current={isActive(path, it.href) ? 'page' : undefined}
                    className={clsx(
                      'flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors',
                      isActive(path, it.href) ? 'bg-muted font-medium text-fg' : 'text-fg-muted hover:bg-muted/60 hover:text-fg',
                    )}
                  >
                    {it.icon}
                    <span className="flex-1">{it.label}</span>
                    {it.badge === 'approvals' && live.approvals ? (
                      <span className="rounded-full bg-amber-500 px-1.5 text-[11px] font-semibold text-white">{live.approvals}</span>
                    ) : null}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      <div className="mt-auto px-2 text-[11px] text-fg-subtle">
        <span className={clsx('mr-1.5 inline-block size-1.5 rounded-full', live.connected ? 'bg-emerald-500' : 'bg-fg-subtle')} />
        {live.connected ? 'Live updates on' : 'Reconnecting…'}
      </div>
    </nav>
  );
}

interface Notification { id: string; type: string; title: string; body: string | null; link: string | null; readAt: string | null; createdAt: string }

function Notifications() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const live = useLive();
  const qc = useQueryClient();
  const router = useRouter();
  const { data, isLoading } = useQuery({ queryKey: ['notifications'], queryFn: () => api.get<Notification[]>('notifications?limit=30'), enabled: open });
  const markAll = useMutation({ mutationFn: () => api.post('notifications/read-all'), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen((o) => !o)} className="relative rounded-md p-2 text-fg-muted hover:bg-muted hover:text-fg" aria-label={`Notifications${live.unread ? ` (${live.unread} unread)` : ''}`}>
        <Bell className="size-4" />
        {live.unread > 0 && <span className="absolute top-1 right-1 grid min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[10px] font-semibold text-white">{live.unread > 99 ? '99+' : live.unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-40 mt-2 w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface shadow-xl">
          <div className="flex items-center justify-between border-b border-line px-3 py-2">
            <span className="text-sm font-semibold">Notifications</span>
            <Button size="sm" variant="ghost" icon={<CheckCheck className="size-3.5" />} onClick={() => markAll.mutate()} disabled={!live.unread}>
              Mark all read
            </Button>
          </div>
          <div className="max-h-[60vh] overflow-y-auto">
            {isLoading ? (
              <Spinner />
            ) : !data?.length ? (
              <div className="p-6 text-center text-sm text-fg-muted">Nothing yet.</div>
            ) : (
              data.map((n) => (
                <button
                  key={n.id}
                  onClick={async () => {
                    if (!n.readAt) await api.post(`notifications/${n.id}/read`).catch(() => undefined);
                    qc.invalidateQueries({ queryKey: ['notifications'] });
                    setOpen(false);
                    if (n.link?.startsWith('/')) router.push(n.link);
                  }}
                  className={clsx('block w-full border-b border-line px-3 py-2.5 text-left last:border-0 hover:bg-muted/60', !n.readAt && 'bg-accent/5')}
                >
                  <div className="flex items-start gap-2">
                    {!n.readAt && <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent" />}
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-fg">{n.title}</div>
                      {n.body && <div className="mt-0.5 line-clamp-2 text-xs text-fg-muted">{n.body}</div>}
                      <div className="mt-1 text-[11px] text-fg-subtle">{ago(n.createdAt)}</div>
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ThemeToggle() {
  const { dark, setTheme } = useTheme();
  return (
    <button
      onClick={() => setTheme(dark ? 'light' : 'dark')}
      className="rounded-md p-2 text-fg-muted hover:bg-muted hover:text-fg"
      aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
    >
      {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
    </button>
  );
}

function UserMenu() {
  const { data: me } = useMe();
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <div className="hidden text-right sm:block">
        <div className="text-xs font-medium text-fg">{me?.name}</div>
        <div className="text-[11px] text-fg-muted">{me?.role.name}</div>
      </div>
      <button
        className="rounded-md p-2 text-fg-muted hover:bg-muted hover:text-fg"
        aria-label="Sign out"
        title="Sign out"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await fetch('/bff/auth/logout', { method: 'POST', headers: { 'x-az-csrf': '1' } }).catch(() => undefined);
          window.location.href = '/login';
        }}
      >
        <LogOut className="size-4" />
      </button>
    </div>
  );
}

function EmergencyBanner() {
  const live = useLive();
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  if (!live.emergencyStop) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 bg-red-600 px-4 py-2 text-sm text-white" role="alert">
      <ShieldAlert className="size-4" />
      <span className="flex-1 font-medium">Emergency stop is on: every agent is paused. Nothing is researched, sent or booked until it is resumed.</span>
      {can('agents:control') && (
        <ConfirmButton
          size="sm"
          title="Resume all agents?"
          body="Queued work (research, outreach, replies, bookings) starts again, within the usual budgets and approval rules."
          confirmLabel="Resume agents"
          onConfirm={async () => {
            try {
              await api.post('agents/control/resume');
              toast('Agents resumed');
              qc.invalidateQueries();
            } catch (e) {
              toast(errorMessage(e), 'error');
              throw e;
            }
          }}
        >
          Resume
        </ConfirmButton>
      )}
    </div>
  );
}

function Frame({ children }: { children: ReactNode }) {
  const [drawer, setDrawer] = useState(false);
  const { data: me, error } = useMe();
  useApplyUserTimeZone();
  const path = usePathname();
  useEffect(() => setDrawer(false), [path]);

  if (error) {
    return <div className="p-8 text-sm text-fg-muted">Could not load your account. {errorMessage(error)}</div>;
  }
  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 border-r border-line bg-surface lg:block">
        <Sidebar />
      </aside>
      {drawer && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-0 left-0 w-64 border-r border-line bg-surface">
            <button className="absolute top-3 right-3 rounded p-1 text-fg-muted hover:bg-muted" onClick={() => setDrawer(false)} aria-label="Close menu">
              <X className="size-4" />
            </button>
            <Sidebar onNavigate={() => setDrawer(false)} />
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <EmergencyBanner />
        <header className="sticky top-0 z-30 flex h-12 items-center gap-2 border-b border-line bg-surface/90 px-3 backdrop-blur lg:px-6">
          <button className="rounded-md p-2 text-fg-muted hover:bg-muted lg:hidden" onClick={() => setDrawer(true)} aria-label="Open menu">
            <Menu className="size-4" />
          </button>
          <div className="flex-1" />
          <ThemeToggle />
          <Notifications />
          <UserMenu />
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-3 py-5 lg:px-6">{me ? children : <Spinner />}</main>
      </div>
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  return (
    <LiveProvider>
      <Frame>{children}</Frame>
    </LiveProvider>
  );
}
