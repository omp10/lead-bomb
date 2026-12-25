import { describe, expect, it } from 'vitest';
import { handsChatToPerson, quietChatAt, renderTemplate, replyNeedsPerson, templateBlanks, templateValues, templateVariableSchema, websiteInText, whatsappErrorAction } from './whatsapp';

const facts = { fullName: 'Asha Verma', companyName: 'City Cabs', city: null, product: 'Appzeto Taxi', ourCompany: 'Appzeto' };
const ist = { timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5], startHour: 10, endHour: 18 };

describe('templates', () => {
  it('fills numbered blanks in number order and named blanks in text order', () => {
    expect(templateBlanks('{{2}} and {{1}} and {{2}}')).toEqual(['1', '2']);
    expect(templateBlanks('Hi {{name}} from {{city}}')).toEqual(['name', 'city']);
  });
  it('writes exactly what the person receives', () => {
    const body = 'Hello {{1}}, {{2}} here. {{3}} for {{4}}?';
    const values = templateValues(['first_name', 'our_company', 'product', 'company_name'], facts);
    expect(renderTemplate(body, templateBlanks(body), values)).toBe('Hello Asha, Appzeto here. Appzeto Taxi for City Cabs?');
  });
  it('never sends an empty value or a line break', () => {
    expect(templateValues(['first_name', 'city', 'text:a\n\nb'], { ...facts, fullName: null })).toEqual(['there', 'your city', 'a b']);
  });
  it('accepts only known fields or fixed text', () => {
    expect(templateVariableSchema.safeParse('first_name').success).toBe(true);
    expect(templateVariableSchema.safeParse('text:Diwali').success).toBe(true);
    expect(templateVariableSchema.safeParse('text: ').success).toBe(false);
    expect(templateVariableSchema.safeParse('password').success).toBe(false);
  });
});

describe('delivery errors', () => {
  it('stops, halts or slows down', () => {
    expect(whatsappErrorAction('131050').kind).toBe('stopped');
    expect(whatsappErrorAction('131048').kind).toBe('halt');
    expect(whatsappErrorAction('130429').kind).toBe('slow_down');
    expect(whatsappErrorAction('131026').kind).toBe('none');
    expect(whatsappErrorAction(null).kind).toBe('none');
  });
});

describe('quietChatAt', () => {
  it('writes in working hours while the window is open', () => {
    const last = new Date('2026-12-15T09:00:00Z'); // Tuesday 14:30 IST
    const at = quietChatAt(last, ist, last)!;
    expect(at.getTime() - last.getTime()).toBeLessThanOrEqual(22 * 3_600_000);
    expect(at.toISOString()).toBe('2026-12-16T07:00:00.000Z');
  });
  it('gives up when only a weekend follows', () => {
    const last = new Date('2026-12-18T12:00:00Z'); // Friday 17:30 IST
    expect(quietChatAt(last, ist, last)).toBeNull();
  });
});

describe('websiteInText', () => {
  it('finds their site and ignores mail and social addresses', () => {
    expect(websiteInText('our site is www.citycabs.in please check')).toBe('https://citycabs.in/');
    expect(websiteInText('see https://shop.abc.co.in/menu')).toBe('https://shop.abc.co.in/');
    expect(websiteInText('mail me at raj@citycabs.in')).toBeNull();
    expect(websiteInText('instagram.com/citycabs')).toBeNull();
    expect(websiteInText('ok.thanks bro')).toBeNull();
  });
});

describe('replyNeedsPerson', () => {
  const base = { channel: 'WHATSAPP', intent: 'pricing_question', reasons: 1, blocked: false, hasReply: true };
  it('sends a safe holding reply on WhatsApp and holds everything risky', () => {
    expect(replyNeedsPerson(base)).toBe(false);
    expect(replyNeedsPerson({ ...base, blocked: true })).toBe(true);
    for (const intent of ['negotiation', 'angry', 'wants_human']) {
      expect(replyNeedsPerson({ ...base, intent })).toBe(false);
      expect(replyNeedsPerson({ ...base, intent, blocked: true })).toBe(true);
      expect(replyNeedsPerson({ ...base, intent, channel: 'EMAIL' })).toBe(true);
    }
    expect(replyNeedsPerson({ ...base, intent: 'legal' })).toBe(true);
    expect(replyNeedsPerson({ ...base, hasReply: false })).toBe(true);
    expect(replyNeedsPerson({ ...base, channel: 'EMAIL' })).toBe(true);
    expect(replyNeedsPerson({ ...base, channel: 'EMAIL', reasons: 0 })).toBe(false);
  });
  it('keeps the AI in a WhatsApp chat after an angry message, not after a request for a person', () => {
    expect(handsChatToPerson('WHATSAPP', 'angry')).toBe(false);
    expect(handsChatToPerson('EMAIL', 'angry')).toBe(true);
    expect(handsChatToPerson('WHATSAPP', 'wants_human')).toBe(true);
    expect(handsChatToPerson('WHATSAPP', 'legal')).toBe(true);
    expect(handsChatToPerson('WHATSAPP', 'question')).toBe(false);
  });
});
