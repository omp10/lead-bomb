import { describe, expect, it } from 'vitest';
import { deskHref, splitDesk } from './desk';

describe('the two sides of the panel', () => {
  it('reads the side from the address', () => {
    expect(splitDesk('/')).toEqual({ desk: 'india', path: '/' });
    expect(splitDesk('/leads/a')).toEqual({ desk: 'india', path: '/leads/a' });
    expect(splitDesk('/international')).toEqual({ desk: 'international', path: '/' });
    expect(splitDesk('/international/leads/a')).toEqual({ desk: 'international', path: '/leads/a' });
    expect(splitDesk('/internationals')).toEqual({ desk: 'india', path: '/internationals' });
  });
  it('keeps links on the same side', () => {
    expect(deskHref('india', '/leads?stage=NEW')).toBe('/leads?stage=NEW');
    expect(deskHref('international', '/')).toBe('/international');
    expect(deskHref('international', '/?x=1')).toBe('/international?x=1');
    expect(deskHref('international', '/leads?stage=NEW')).toBe('/international/leads?stage=NEW');
    expect(deskHref('international', '/international/leads')).toBe('/international/leads');
  });
  it('leaves other addresses alone', () => {
    for (const h of ['/bff/audits/1/report', '/brief/1', '/login', 'https://x.example/a', '//x.example', '#top', 'tel:+91']) expect(deskHref('international', h)).toBe(h);
  });
});
