import { verifyUnsubscribeToken } from '@appzeto/shared';
import { describe, expect, it } from 'vitest';
import { composeEmail, composeWhatsApp, unsubscribeUrl } from './compose';

const KEY = Buffer.alloc(32, 3).toString('base64');
const footer = {
  senderName: 'Appzeto Team',
  aiDisclosure: "This message was written with the help of Appzeto's AI assistant.",
  companyLegalName: 'Appzeto',
  companyAddress: 'Indore, India',
  unsubscribeUrl: 'https://api.x/api/v1/u/t',
};

describe('composeEmail', () => {
  it('appends sender, AI disclosure, address and unsubscribe to AI emails', () => {
    const { text, html } = composeEmail('Hi Priya,\n\nAn idea.', { ...footer, aiWritten: true });
    expect(text).toContain(footer.aiDisclosure);
    expect(text).toContain('Unsubscribe: https://api.x/api/v1/u/t');
    expect(text).toContain('Indore, India');
    expect(html).toContain('href="https://api.x/api/v1/u/t"');
  });
  it('omits the AI disclosure for human-written emails', () => {
    expect(composeEmail('Hello', { ...footer, aiWritten: false }).text).not.toContain(footer.aiDisclosure);
  });
  it('offers WhatsApp only when there is a link', () => {
    const url = 'https://wa.me/919876543210?text=Hi%20there';
    const { text, html } = composeEmail('Hello', { ...footer, aiWritten: true, whatsappUrl: url });
    expect(text).toContain(url);
    expect(html).toContain(`href="${url}"`);
    expect(composeEmail('Hello', { ...footer, aiWritten: true, whatsappUrl: null }).text).not.toContain('WhatsApp');
  });
  it('escapes HTML in the body', () => {
    expect(composeEmail('<script>alert(1)</script>', { ...footer, aiWritten: true }).html).not.toContain('<script>');
  });
});

describe('composeWhatsApp', () => {
  it('discloses the AI only in its first message', () => {
    expect(composeWhatsApp('Sure!', true, true, 'Acme')).toMatch(/Acme's AI assistant/);
    expect(composeWhatsApp('Sure!', true, false, 'Acme')).toBe('Sure!');
    expect(composeWhatsApp('Sure!', false, true, 'Acme')).toBe('Sure!');
  });
});

describe('unsubscribeUrl', () => {
  it('builds a verifiable link under the API prefix', () => {
    const url = unsubscribeUrl('https://api.appzeto.com/', KEY, 'email:a@b.in', 'c1');
    expect(url.startsWith('https://api.appzeto.com/api/v1/u/')).toBe(true);
    expect(verifyUnsubscribeToken(url.split('/u/')[1]!, KEY)?.target).toBe('email:a@b.in');
  });
});

describe('composeWhatsApp', () => {
  const notice = "Hi! I'm Appzeto's AI assistant (a person can join any time). ";
  it('introduces the AI in its first message only', () => {
    expect(composeWhatsApp('What would you like to build?', true, true, 'Appzeto')).toBe(`${notice}What would you like to build?`);
    expect(composeWhatsApp('What would you like to build?', true, false, 'Appzeto')).toBe('What would you like to build?');
    expect(composeWhatsApp('What would you like to build?', false, true, 'Appzeto')).toBe('What would you like to build?');
  });
  it('does not introduce it twice', () => {
    const own = "Hi Om, thanks for reaching out! I'm Appzeto's AI assistant. What are you looking to build?";
    expect(composeWhatsApp(own, true, true, 'Appzeto')).toBe(own);
    expect(composeWhatsApp('We can build an AI assistant for your shop.', true, true, 'Appzeto')).toContain(notice);
  });
});
