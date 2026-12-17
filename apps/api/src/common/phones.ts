/** Every number we hold for a business, once each. The same number is often stored with and without its country code. */
export function phoneList(rows: { name: string | null; phone: string | null }[]): { name: string | null; number: string; label: string }[] {
  const seen = new Map<string, { name: string | null; number: string; label: string }>();
  for (const r of rows) {
    const label = r.phone?.trim();
    const digits = label?.replace(/\D/g, '') ?? '';
    if (!label || digits.length < 7) continue;
    const key = digits.slice(-10);
    const known = seen.get(key);
    if (known) known.name ??= r.name;
    else seen.set(key, { name: r.name, number: `${label.startsWith('+') ? '+' : ''}${digits}`, label });
  }
  return [...seen.values()];
}
