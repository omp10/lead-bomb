export interface Person {
  phone: string;
  name?: string;
  company?: string;
  city?: string;
  email?: string;
  website?: string;
}

const COLUMNS: Record<string, keyof Person> = {
  phone: 'phone', mobile: 'phone', number: 'phone', whatsapp: 'phone', 'phone number': 'phone', 'mobile number': 'phone', 'whatsapp number': 'phone', contact: 'phone',
  name: 'name', 'full name': 'name', 'contact name': 'name',
  company: 'company', business: 'company', 'company name': 'company', 'business name': 'company', shop: 'company',
  city: 'city', email: 'email', 'e-mail': 'email', website: 'website', site: 'website',
};

/** One CSV or tab-separated line, with quoted values. */
function cells(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else quoted = !quoted;
    } else if (ch === sep && !quoted) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  return [...out, cur.trim()];
}

const isPhone = (s: string) => /^[+\d][\d\s()./-]{7,}$/.test(s) && s.replace(/\D/g, '').length >= 10;

/**
 * Reads a pasted list or CSV file. With a heading row the columns may come in any order; without
 * one, the phone number is found by its looks and the rest is read as name, business, city.
 */
export function parsePeople(text: string): Person[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const sep = lines[0]!.includes('\t') ? '\t' : lines[0]!.includes(';') && !lines[0]!.includes(',') ? ';' : ',';
  const head = cells(lines[0]!, sep).map((h) => COLUMNS[h.toLowerCase().replace(/_/g, ' ')]);
  const hasHead = head.includes('phone');
  return lines.slice(hasHead ? 1 : 0).map((line) => {
    const row = cells(line, sep);
    if (hasHead) {
      const p: Person = { phone: '' };
      head.forEach((key, i) => {
        if (key && row[i]) p[key] = row[i];
      });
      return p;
    }
    const at = row.findIndex(isPhone);
    const rest = row.filter((c, i) => i !== at && c);
    const take = (re: RegExp) => {
      const i = rest.findIndex((c) => re.test(c));
      return i >= 0 ? rest.splice(i, 1)[0] : undefined;
    };
    const email = take(/^\S+@\S+\.\S+$/);
    const website = take(/^(https?:\/\/|www\.)\S+$/i);
    return { phone: at >= 0 ? row[at]! : (row[0] ?? ''), name: rest[0], company: rest[1], city: rest[2], email, website };
  });
}

export const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '–');
