import { z } from 'zod';
import { foldArabic } from './fold-arabic';

/**
 * Per-message rules, no AI: which language a prospect writes in, and whether a message
 * shows buying intent strong enough to call them right now ("ultra-hot").
 */

export type ChatLanguage = 'en' | 'hi' | 'hinglish' | 'ar';

/** Hindi words as Indians type them in English letters. Words that are also common English words are left out. */
const HINGLISH = new Set(
  (
    'haan haa nahi nahin nhi kya kyu kyun kaise kaisa kaisi kitna kitne kitni kab kaha kahan kaun hai hain hoga hogi honge ' +
    'tha thi karna karo karenge karunga karungi kar diya kariye kijiye chahiye chaiye chahte chahta chahti bhai bhaiya ji sir ji ' +
    'aap aapka aapki aapke apna apni hum humara humko hame hamare mera meri mere mujhe muje tum tumhara accha acha achha theek thik ' +
    'thoda zyada jyada abhi baad mein bhi lekin aur matlab samajh samjha bata batao bataiye bhejo bhejiye bhej dijiye ' +
    'dekh dekho dekhte paisa paise rupay rupaye lagega lagta lagegi sakte sakta sakti milega milegi wala wali wale kuch sab bahut ' +
    'bohot ekdum bilkul shuru jaldi kal parso aaj raat subah shaam hafte mahine saal dukaan dukan dhanda kaam'
  ).split(/\s+/),
);

/** Language of one message: Devanagari → Hindi; English letters with enough Hindi words → Hinglish. */
export function detectLanguage(text: string): { language: ChatLanguage; confidence: number } {
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (!letters.length) return { language: 'en', confidence: 0 };
  const deva = (text.match(/[ऀ-ॿ]/g) ?? []).length;
  if (deva / letters.length > 0.3) return { language: 'hi', confidence: Math.min(1, deva / letters.length + 0.2) };
  const arabic = (text.match(/[\u0620-\u064A\u066E-\u06D3]/g) ?? []).length;
  // Urdu shares the script; its own letters tell the two apart. We do not reply in Urdu.
  if (arabic / letters.length > 0.3) return /[ٹڈڑںےھہ]/.test(text) ? { language: 'en', confidence: 0.6 } : { language: 'ar', confidence: Math.min(1, arabic / letters.length + 0.3) };
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  if (!words.length) return { language: 'en', confidence: 0.3 };
  const hits = words.filter((w) => HINGLISH.has(w)).length;
  const share = hits / words.length;
  if (hits >= 2 && share >= 0.15) return { language: 'hinglish', confidence: Math.min(1, 0.5 + share) };
  if (hits >= 1 && words.length <= 4) return { language: 'hinglish', confidence: 0.5 };
  return { language: 'en', confidence: Math.min(1, 0.6 + (1 - share) * 0.3) };
}

/** Reply instruction for the AI. */
export function languageGuide(language: ChatLanguage | null | undefined) {
  if (language === 'hi') return 'The prospect writes in Hindi: reply in simple, polite Hindi (Devanagari). Keep product names, numbers and links in English.';
  if (language === 'ar')
    return 'The prospect writes in Arabic: reply in clear, polite business Arabic that readers across the Gulf understand (simple Modern Standard Arabic, no heavy dialect). Keep product names and links in English and write numbers with the digits 0-9. Approved knowledge may be in English: translate it faithfully and add nothing. Every rule about prices, timelines and promises applies in Arabic too.';
  if (language === 'hinglish')
    return 'The prospect writes in Hinglish: reply in Hinglish the way Indians text on WhatsApp, Hindi words in English letters mixed with English (for example "Ji bilkul, hum ye kar sakte hain. Aapka budget roughly kitna hai?"). Always the respectful "aap", never "tu" or "tum". Keep product names, prices and numbers in English. Short sentences.';
  return 'Reply in English, matching their tone.';
}

export const signalsConfigSchema = z.object({
  /** Any of these = ultra-hot: call now */
  ultra: z.array(z.string().min(2).max(80)).max(300),
  /** Strong interest: raises intent, no alarm */
  hot: z.array(z.string().min(2).max(80)).max(300),
  /** Words that mean they are talking money (sets budget) and time pressure (sets urgency) */
  budget: z.array(z.string().min(1).max(80)).max(100),
  urgency: z.array(z.string().min(2).max(80)).max(100),
});
export type SignalsConfig = z.infer<typeof signalsConfigSchema>;

/** Also added to stored settings by the migration 20261223090000_webchat_arabic. Spelling variants are folded. */
export const ARABIC_SIGNALS = {
  ultra: ['عرض سعر', 'عرض السعر', 'عرض اسعار', 'ارسل الفاتورة', 'متى يمكننا البدء', 'متى نبدأ', 'متى تبدأون', 'جاهزون للبدء', 'جاهز للبدء', 'لنبدأ', 'كيف ادفع', 'كيف ندفع', 'طريقة الدفع', 'الدفعة الاولى', 'ميزانيتي', 'ميزانيتنا', 'السعر النهائي', 'افضل سعر', 'اتصل بي الان', 'اتصل بي اليوم', 'اتصل بي', 'اتصلوا بي', 'بشكل عاجل'],
  hot: ['مهتم', 'مهتمة', 'مهتمون', 'اريد تفاصيل', 'تفاصيل اكثر', 'مزيد من التفاصيل', 'السعر', 'سعر', 'الاسعار', 'اسعار', 'كم التكلفة', 'التكلفة', 'كم يكلف', 'عرض تجريبي', 'ديمو', 'المميزات', 'اجتماع', 'موعد'],
  budget: ['ميزانية', 'الميزانية', 'ميزانيتي', 'ميزانيتنا', 'السعر', 'سعر', 'الاسعار', 'التكلفة', 'درهم', 'ريال', 'دينار'],
  urgency: ['عاجل', 'بشكل عاجل', 'اليوم', 'غدا', 'هذا الاسبوع', 'فورا', 'باسرع وقت', 'الان'],
};

export const SIGNALS_DEFAULT: SignalsConfig = {
  ultra: [
    'send quotation', 'send the quotation', 'send a quotation', 'send quote', 'send the quote', 'send me the quote', 'share quotation', 'share the quote', 'quotation bhejo', 'quote bhejo', 'quotation bhej', 'quotation chahiye',
    'when can you start', 'when can we start', 'kab start', 'kab shuru', 'kab tak ho jayega', 'kitne din me', 'kitne din mein', 'ready to start', "let's start", 'lets start', "let's proceed", 'lets proceed', 'go ahead', 'we are ready', 'hum ready hai', 'final kar do', 'finalize',
    'advance payment', 'advance kitna', 'how to pay', 'payment kaise', 'send invoice', 'send the invoice', 'bank details', 'send agreement', 'agreement bhejo', 'sign the contract',
    'my budget is', 'our budget is', 'budget hai', 'final price', 'best price', 'lowest price', 'last price', 'kitne me ho jayega', 'kitne mein ho jayega', 'kitne me banega', 'kitne mein banega',
    'call me now', 'call me today', 'abhi call', 'call karo', 'call kijiye', 'call kar do', 'please call', 'need it urgently', 'urgent requirement', 'jaldi chahiye', 'asap',
    'कोटेशन भेजो', 'कब शुरू', 'कितने में', 'कॉल करो', 'जल्दी चाहिए',
    ...ARABIC_SIGNALS.ultra,
  ],
  hot: [
    'interested', 'intrested', 'yes interested', 'tell me more', 'send details', 'details bhejo', 'details bhejiye', 'more details', 'brochure', 'price', 'pricing', 'cost', 'charges', 'kitna', 'kitne ka', 'rate kya',
    'demo', 'show me', 'dikhao', 'features', 'timeline', 'how long', 'can you build', 'ban sakta', 'bana sakte', 'possible hai', 'meeting', 'schedule a call', 'call back',
    ...ARABIC_SIGNALS.hot,
  ],
  budget: ['budget', 'price', 'cost', 'kitna', 'kitne', 'rate', 'charges', 'lakh', 'lakhs', 'thousand', 'hazar', 'rs', 'inr', '₹', 'payment', 'advance', ...ARABIC_SIGNALS.budget],
  urgency: ['urgent', 'urgently', 'asap', 'jaldi', 'today', 'aaj', 'tomorrow', 'kal', 'this week', 'is hafte', 'immediately', 'turant', 'abhi', ...ARABIC_SIGNALS.urgency],
};

export interface MessageSignal {
  level: 'ultra' | 'hot' | null;
  matched: string[];
  budget: boolean;
  urgency: boolean;
}

const norm = (s: string) => ` ${foldArabic(s.toLowerCase()).replace(/[’']/g, "'").replace(/₹/g, ' ₹ ').replace(/[^\p{L}\p{N}'₹]+/gu, ' ').trim()} `;

/** Buying signals in one prospect message (phrases match on word boundaries). */
export function messageSignals(text: string, cfg: SignalsConfig = SIGNALS_DEFAULT): MessageSignal {
  const t = norm(text);
  const has = (p: string) => t.includes(norm(p));
  const ultra = cfg.ultra.filter(has);
  const hot = ultra.length ? [] : cfg.hot.filter(has);
  return {
    level: ultra.length ? 'ultra' : hot.length ? 'hot' : null,
    matched: (ultra.length ? ultra : hot).slice(0, 5),
    budget: cfg.budget.some(has),
    urgency: cfg.urgency.some(has),
  };
}

export const alertsConfigSchema = z.object({
  /** Team WhatsApp numbers (E.164) told about ultra-hot leads and new enquiries */
  whatsappNumbers: z.array(z.string().regex(/^\+[1-9]\d{7,14}$/)).max(20),
  /** Numbers for the International desk; empty = the numbers above get those alerts too */
  internationalNumbers: z.array(z.string().regex(/^\+[1-9]\d{7,14}$/)).max(20).default([]),
  /** Approved WhatsApp utility template with 3 body parameters: company, what they said, link. Empty = in-app alerts only. */
  whatsappTemplate: z.string().max(100).nullable(),
  templateLanguage: z.string().max(10),
  /** Minutes an ultra-hot lead may wait before the next person is told; 0 = only the first person */
  handOnMinutes: z.number().int().min(0).max(240).default(15),
  /** Each salesperson's summary of the day, at this hour in their own time zone */
  morningReport: z.boolean().default(true),
  reportHour: z.number().int().min(5).max(12).default(8),
  /** Approved WhatsApp utility template with 3 body parameters: name, summary, link. Empty = report in the app only. */
  reportTemplate: z.string().max(100).nullable().default(null),
});
export type AlertsConfig = z.infer<typeof alertsConfigSchema>;
export const ALERTS_DEFAULT: AlertsConfig = { whatsappNumbers: [], internationalNumbers: [], whatsappTemplate: null, templateLanguage: 'en', handOnMinutes: 15, morningReport: true, reportHour: 8, reportTemplate: null };
