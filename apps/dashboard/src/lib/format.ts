let zone = 'Asia/Kolkata';
export const setDisplayTimeZone = (tz: string) => {
  zone = tz;
};
export const displayTimeZone = () => zone;

const dtf = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', { timeZone: zone, ...opts });

export function fmtDateTime(d: string | Date | null | undefined): string {
  if (!d) return '—';
  return dtf({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d));
}
export function fmtDate(d: string | Date | null | undefined): string {
  if (!d) return '—';
  return dtf({ day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(d));
}
export function fmtTime(d: string | Date): string {
  return dtf({ hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d));
}
export function fmtWeekdayDate(d: string | Date): string {
  return dtf({ weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(d));
}

export function ago(d: string | Date | null | undefined): string {
  if (!d) return '—';
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  const a = Math.abs(s);
  const v = a < 60 ? `${a}s` : a < 3600 ? `${Math.floor(a / 60)}m` : a < 86_400 ? `${Math.floor(a / 3600)}h` : `${Math.floor(a / 86_400)}d`;
  return s < 0 ? `in ${v}` : `${v} ago`;
}

export function usd(n: number | string | null | undefined, digits = 2): string {
  const v = Number(n ?? 0);
  return `$${v.toFixed(v > 0 && v < 0.01 ? 4 : digits)}`;
}
export function inr(n: number): string {
  return `₹${Math.round(n).toLocaleString('en-IN')}`;
}
