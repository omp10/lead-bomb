import { describe, expect, it } from 'vitest';
import { parsePeople } from './whatsapp';

describe('parsePeople', () => {
  it('reads a CSV with headings in any order and quoted commas', () => {
    expect(parsePeople('\uFEFFName,WhatsApp Number,Company\r\nAsha,98123 45678,"City Cabs, Indore"')).toEqual([{ phone: '98123 45678', name: 'Asha', company: 'City Cabs, Indore' }]);
  });
  it('finds the phone number without headings', () => {
    expect(parsePeople('Asha, +91 98123 45678, City Cabs, a@b.in')).toEqual([{ phone: '+91 98123 45678', name: 'Asha', company: 'City Cabs', city: undefined, email: 'a@b.in', website: undefined }]);
    expect(parsePeople('9812345678\n9812345679').map((p) => p.phone)).toEqual(['9812345678', '9812345679']);
  });
  it('reads rows copied from a spreadsheet', () => {
    expect(parsePeople('phone\tcity\n9812345678\tPune')).toEqual([{ phone: '9812345678', city: 'Pune' }]);
  });
  it('gives nothing for an empty box', () => expect(parsePeople(' \n ')).toEqual([]));
});
