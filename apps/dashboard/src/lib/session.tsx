'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { api } from './api';
import { currentDesk } from './desk';
import { setDisplayTimeZone } from './format';

export interface Me {
  id: string;
  email: string;
  name: string;
  timezone: string;
  isSalesRep: boolean;
  role: { key: string; name: string };
  permissions: string[];
}

export function useMe() {
  return useQuery({ queryKey: ['me'], queryFn: () => api.get<Me>('auth/me'), staleTime: 5 * 60_000 });
}

/** Permission check for hiding controls; the API enforces the same permissions. */
export function useCan() {
  const { data } = useMe();
  return (p: string) => Boolean(data?.permissions.includes(p));
}

export function useApplyUserTimeZone() {
  const { data } = useMe();
  useEffect(() => {
    if (data?.timezone) setDisplayTimeZone(data.timezone);
  }, [data?.timezone]);
}

/* ───────────── Live updates ───────────── */

export interface LiveCounts {
  connected: boolean;
  unread: number;
  approvals: number | null;
  emergencyStop: boolean | null;
}

const LiveCtx = createContext<LiveCounts>({ connected: false, unread: 0, approvals: null, emergencyStop: null });
export const useLive = () => useContext(LiveCtx);

/** Which cached queries each server topic invalidates (by first key segment). */
const TOPIC_KEYS: Record<string, string[]> = {
  notifications: ['notifications'],
  approvals: ['approvals', 'overview', 'conversation'],
  conversations: ['conversations', 'conversation', 'overview', 'whatsapp'],
  meetings: ['meetings', 'meeting', 'overview'],
  leads: ['leads', 'lead', 'score', 'overview', 'campaigns'],
  agents: ['agents', 'runs', 'overview', 'usage', 'agent-control'],
};

export function LiveProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [state, setState] = useState<LiveCounts>({ connected: false, unread: 0, approvals: null, emergencyStop: null });

  useEffect(() => {
    let es: EventSource | null = null;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      es = new EventSource(`/bff/events?desk=${currentDesk()}`);
      es.onopen = () => setState((s) => ({ ...s, connected: true }));
      es.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { changed: string[]; unread: number; approvals: number | null; emergencyStop: boolean | null };
          setState({ connected: true, unread: msg.unread, approvals: msg.approvals, emergencyStop: msg.emergencyStop });
          const keys = new Set(msg.changed.flatMap((t) => TOPIC_KEYS[t] ?? []));
          if (keys.size) qc.invalidateQueries({ predicate: (q) => keys.has(String(q.queryKey[0])) });
        } catch {
          /* ignore malformed events */
        }
      };
      es.onerror = () => {
        setState((s) => ({ ...s, connected: false }));
        es?.close();
        if (closed) return;
        // The stream ends every 10 minutes by design; reconnect, and check the session if it keeps failing.
        retry = setTimeout(async () => {
          const r = await fetch('/bff/auth/me', { cache: 'no-store' }).catch(() => null);
          if (r?.status === 401) {
            window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
            return;
          }
          connect();
        }, 3_000);
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      es?.close();
    };
  }, [qc]);

  return <LiveCtx.Provider value={state}>{children}</LiveCtx.Provider>;
}
