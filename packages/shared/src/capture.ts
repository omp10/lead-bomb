import { z } from 'zod';
import { normalizePhone } from './enquiries';

/**
 * Ways for a buyer to reach us first: the "Chat on WhatsApp" button, a QR code, an enquiry
 * form and a referral form. Public pages live under /api/v1/p/.
 */
export const captureConfigSchema = z.object({
  /** The number the button and QR code open, e.g. +919876543210. Empty = they open the enquiry form. */
  whatsappNumber: z.string().regex(/^\+[1-9]\d{7,14}$/, 'Use the full number with country code, e.g. +919876543210').nullable(),
  /** Message already typed for the visitor */
  greeting: z.string().trim().min(2).max(200),
  contactForm: z.boolean(),
  referralForm: z.boolean(),
  /** What someone gets for a referral, shown on the form. Empty = nothing is promised. */
  referralReward: z.string().trim().min(3).max(200).nullable(),
  /** A WhatsApp message from a number we do not know becomes a lead and gets an answer */
  newChatsBecomeLeads: z.boolean(),
  /** Most form entries accepted in 24 hours (stops spam from using up the AI budget) */
  dailyFormLimit: z.number().int().min(1).max(5_000),
});
export type CaptureConfig = z.infer<typeof captureConfigSchema>;
export const CAPTURE_DEFAULT: CaptureConfig = {
  whatsappNumber: null,
  greeting: 'Hi, I would like to know more about your services.',
  contactForm: true,
  referralForm: true,
  referralReward: null,
  newChatsBecomeLeads: true,
  dailyFormLimit: 100,
};

export const captureUrls = (apiPublicUrl: string) => {
  const p = `${apiPublicUrl.replace(/\/+$/, '')}/api/v1/p`;
  return { chat: `${p}/chat`, contact: `${p}/contact`, refer: `${p}/refer`, widget: `${p}/widget.js` };
};

/** WhatsApp's own click-to-chat link; null when no number is set. */
export const whatsappChatUrl = (c: Pick<CaptureConfig, 'whatsappNumber' | 'greeting'>) =>
  c.whatsappNumber ? `https://wa.me/${c.whatsappNumber.slice(1)}?text=${encodeURIComponent(c.greeting)}` : null;

/** The script a website includes to show a floating chat button. No cookies, no tracking, nothing read from the page. */
export function widgetScript(chatUrl: string, whatsapp: boolean) {
  const label = whatsapp ? 'Chat on WhatsApp' : 'Contact us';
  return `(function(){var d=document;function add(){if(d.getElementById('engine-chat-button'))return;var a=d.createElement('a');a.id='engine-chat-button';a.href=${JSON.stringify(chatUrl)};a.target='_blank';a.rel='noopener noreferrer';a.textContent=${JSON.stringify(label)};a.style.cssText='position:fixed;right:20px;bottom:20px;z-index:2147483000;background:${whatsapp ? '#128c4b' : '#1f2937'};color:#fff;font:600 15px/1 system-ui,Arial,sans-serif;padding:14px 20px;border-radius:999px;text-decoration:none;box-shadow:0 4px 14px rgba(0,0,0,.25)';d.body.appendChild(a)}if(d.body)add();else d.addEventListener('DOMContentLoaded',add)})();`;
}

const text = (max: number) => z.string().trim().max(max).default('');
const contactFields = { phone: text(40), email: z.union([z.literal(''), z.string().trim().email().max(254)]).default('') };
const reachable = (b: { phone: string; email: string }) => Boolean(normalizePhone(b.phone) || b.email);

export const contactFormSchema = z
  .object({ name: z.string().trim().min(2, 'Please enter your name').max(100), company: text(150), city: text(80), need: z.string().trim().min(5, 'Please tell us what you need').max(2_000), whatsapp: z.string().optional(), ...contactFields })
  .refine(reachable, 'Please enter a valid phone number (with country code if outside India) or email');

export const referralFormSchema = z
  .object({
    yourName: z.string().trim().min(2, 'Please enter your name').max(100),
    yourPhone: z.string().trim().max(40).refine((p) => Boolean(normalizePhone(p)), 'Please enter your own phone number, so we can thank you'),
    name: z.string().trim().min(2, "Please enter your friend's name").max(100),
    company: text(150),
    city: text(80),
    need: z.string().trim().min(5, 'Please tell us what they need').max(2_000),
    agreed: z.literal('yes', 'Please confirm that they agreed to be contacted'),
    ...contactFields,
  })
  .refine(reachable, "Please enter a valid phone number or email for your friend");

/** Kept with a form enquiry; written only by our own public forms. */
export interface FormRaw {
  via: 'form';
  form: 'contact' | 'refer';
  whatsappOptIn?: boolean;
  referrer?: { name: string; phone: string };
}
