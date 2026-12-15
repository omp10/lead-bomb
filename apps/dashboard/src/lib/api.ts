'use client';

import { currentDesk } from './desk';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public issues: { path: string; message: string }[] = [],
  ) {
    super(message);
  }
}

/** Settings errors carry Zod issues as a JSON string in `detail`; turn them into readable issues. */
export function issuesFromDetail(detail: unknown): { path: string; message: string }[] {
  let raw: unknown = detail;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((i): i is { path?: unknown[]; message: string } => typeof i === 'object' && i !== null && typeof (i as { message?: unknown }).message === 'string')
    .map((i) => ({ path: Array.isArray(i.path) ? i.path.join('.') : '', message: i.message }));
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const res = await fetch(`/bff/${path.replace(/^\//, '')}`, {
    method,
    headers: {
      'x-az-csrf': '1',
      'x-az-desk': currentDesk(), // lists answer with this side of the panel only
      accept: 'application/json',
      ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    cache: 'no-store',
  });
  if (res.status === 401) {
    if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
      window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
    }
    throw new ApiError(401, 'Your session has ended. Please sign in again.');
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { message?: string | string[]; issues?: { path: string; message: string }[]; detail?: unknown } | null;
    const msg = Array.isArray(err?.message) ? err.message.join('; ') : (err?.message ?? `Request failed (${res.status})`);
    const issues = err?.issues ?? issuesFromDetail(err?.detail);
    throw new ApiError(res.status, issues.length ? `${msg}: ${issues.map((i) => `${i.path || 'value'} ${i.message}`).join('; ')}` : msg, issues);
  }
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get('content-type') ?? '';
  return (ct.includes('json') ? res.json() : res.text()) as Promise<T>;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  del: <T>(path: string) => request<T>('DELETE', path),
};

/** Builds a query string, dropping empty values. */
export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
