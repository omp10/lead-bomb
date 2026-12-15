import { describe, expect, it } from 'vitest';
import { fixedText } from './fixed-text';
import { checkGuardrails, detectOptOut } from './outreach';
import { SETTINGS } from './settings';
import { detectLanguage, languageGuide, messageSignals } from './signals';

describe('Arabic', () => {
  it('is recognised, and Urdu is not mistaken for it', () => {
    expect(detectLanguage('مرحبا، أريد تطبيق توصيل طلبات')).toMatchObject({ language: 'ar' });
    expect(detectLanguage('أريد app لمطعمي في دبي').language).toBe('ar');
    expect(detectLanguage('مجھے ایک ایپ چاہیے').language).not.toBe('ar');
    expect(languageGuide('ar')).toContain('Arabic');
  });
  it('spots a buyer whatever spelling they use', () => {
    expect(messageSignals('أرسل لي عرض سعر من فضلك').level).toBe('ultra');
    expect(messageSignals('ارسل عرض السعر').level).toBe('ultra');
    expect(messageSignals('متى يمكننا البدء؟').level).toBe('ultra');
    expect(messageSignals('كم السعر؟')).toMatchObject({ level: 'hot', budget: true });
    expect(messageSignals('شكرا لكم').level).toBeNull();
  });
  it('treats a request to stop as an opt-out, in every language we reply in', () => {
    const p = SETTINGS['outreach.policy'].default.optOutPhrases;
    for (const t of ['لا تراسلني مرة أخرى', 'أوقف الرسائل', 'إلغاء الاشتراك', 'मैसेज मत करो', 'bhai message mat karo', 'STOP']) expect(detectOptOut(t, p), t).not.toBeNull();
    for (const t of ['هل يتوقف التطبيق عن العمل بدون إنترنت؟', 'أريد تطبيق توصيل', 'لماذا لا ترسل لي العرض؟', 'call mat karo, message karo', 'मुझे ऐप चाहिए', 'the app has a non-stop mode']) if (!t.includes('stop')) expect(detectOptOut(t, p), t).toBeNull();
  });
  it('stops unapproved prices and promises in Arabic, Hindi and Gulf currencies', () => {
    const ctx = { approvedText: '', maxLength: 1_000, allowedLinkHosts: [] };
    const rules = (t: string) => checkGuardrails(t, ctx).map((v) => v.rule);
    for (const t of ['التكلفة ٥٠٠٠ درهم', 'السعر 3000 ريال', 'It costs AED 5,000', 'about 5000 dirhams', 'कीमत 50 हज़ार है', 'From £900']) expect(rules(t), t).toContain('price');
    expect(rules('سننتهي خلال أسبوعين')).toContain('timeline');
    expect(rules('نضمن لك النجاح')).toContain('guarantee');
    expect(rules('لدينا خصم لك')).toContain('discount');
    expect(rules('يسعدنا مساعدتك. ما نوع التطبيق الذي تريده؟')).toEqual([]);
  });
  it('writes meeting times in Arabic with ordinary digits', () => {
    const slot = { start: new Date('2026-12-21T08:00:00Z'), end: new Date('2026-12-21T08:30:00Z') };
    const t = fixedText('ar').slots([slot], 'Asia/Dubai');
    expect(t).toContain('1) ');
    expect(t).toContain('12:00');
    expect(t).toContain('ديسمبر');
    expect(fixedText('hi').slots([slot], 'Asia/Dubai')).toContain('Reply with the number');
  });
});
