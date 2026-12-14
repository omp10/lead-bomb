import { describe, expect, it } from 'vitest';
import { detectLanguage, languageGuide, messageSignals } from './signals';

describe('detectLanguage', () => {
  it('tells English, Hinglish and Hindi apart', () => {
    expect(detectLanguage('Thanks, can you share more details about the app?').language).toBe('en');
    expect(detectLanguage('haan bhai, kitna lagega pura app banane me?').language).toBe('hinglish');
    expect(detectLanguage('Mujhe ek food delivery app chahiye, budget 2 lakh hai').language).toBe('hinglish');
    expect(detectLanguage('मुझे टैक्सी ऐप चाहिए, कितने में बनेगा?').language).toBe('hi');
    expect(detectLanguage('ok ji').language).toBe('hinglish');
    expect(detectLanguage('I am in Indore, the main office is near the station').language).toBe('en');
  });
  it('gives the AI a matching instruction', () => {
    expect(languageGuide('hinglish')).toContain('aap');
    expect(languageGuide('hi')).toContain('Devanagari');
  });
});

describe('messageSignals', () => {
  it('flags ultra-hot messages in English, Hinglish and Hindi', () => {
    expect(messageSignals('Looks good. Please send the quotation today').level).toBe('ultra');
    expect(messageSignals('theek hai, quotation bhejo aur kab start kar sakte ho?').level).toBe('ultra');
    expect(messageSignals('कोटेशन भेजो').level).toBe('ultra');
    expect(messageSignals("Let's proceed, what's the advance payment?").matched).toContain("let's proceed");
  });
  it('separates interest from noise', () => {
    expect(messageSignals('Interested, can you show me a demo?').level).toBe('hot');
    expect(messageSignals('Not now, maybe next year').level).toBeNull();
    // "pricey" must not match "price"
    expect(messageSignals('sounds pricey').level).toBeNull();
  });
  it('notices money and time pressure', () => {
    const s = messageSignals('budget 3 lakh hai, jaldi chahiye');
    expect(s).toMatchObject({ level: 'ultra', budget: true, urgency: true });
  });
});
