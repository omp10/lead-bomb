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
  /** The website button opens a chat window where the AI answers, instead of WhatsApp or the form */
  webChat: z.boolean().default(false),
  /** Most form entries and new website chats accepted in 24 hours (stops spam from using up the AI budget) */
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
  webChat: false,
  dailyFormLimit: 100,
};

export const captureUrls = (apiPublicUrl: string) => {
  const p = `${apiPublicUrl.replace(/\/+$/, '')}/api/v1/p`;
  return { chat: `${p}/chat`, contact: `${p}/contact`, refer: `${p}/refer`, widget: `${p}/widget.js`, webchat: `${p}/webchat` };
};

/** WhatsApp's own click-to-chat link; null when no number is set. */
export const whatsappChatUrl = (c: Pick<CaptureConfig, 'whatsappNumber' | 'greeting'>) =>
  c.whatsappNumber ? `https://wa.me/${c.whatsappNumber.slice(1)}?text=${encodeURIComponent(c.greeting)}` : null;

/** The link in our emails. The code lets the chat open on the same lead instead of as a stranger. */
export const whatsappEmailUrl = (c: Pick<CaptureConfig, 'whatsappNumber'>, companyName: string, conversationId: string) =>
  whatsappChatUrl({ whatsappNumber: c.whatsappNumber, greeting: `Hi ${companyName}, I got your email and want to know more. (Ref: ${emailRef(conversationId)})` });

export const emailRef = (conversationId: string) => conversationId.slice(-10).toUpperCase();
/** The end of the email conversation's id, or null when the message carries no code. */
export const refFromText = (text: string) => /\(Ref:\s*([A-Z0-9]{10})\)/i.exec(text)?.[1]?.toLowerCase() ?? null;

/** The script a website includes to show a floating chat button. No cookies, no tracking, nothing read from the page. */
export function widgetScript(chatUrl: string, whatsapp: boolean) {
  const label = whatsapp ? 'Chat on WhatsApp' : 'Contact us';
  return `(function(){var d=document;function add(){if(d.getElementById('engine-chat-button'))return;var a=d.createElement('a');a.id='engine-chat-button';a.href=${JSON.stringify(chatUrl)};a.target='_blank';a.rel='noopener noreferrer';a.textContent=${JSON.stringify(label)};a.style.cssText='position:fixed;right:20px;bottom:20px;z-index:2147483000;background:${whatsapp ? '#128c4b' : '#1f2937'};color:#fff;font:600 15px/1 system-ui,Arial,sans-serif;padding:14px 20px;border-radius:999px;text-decoration:none;box-shadow:0 4px 14px rgba(0,0,0,.25)';d.body.appendChild(a)}if(d.body)add();else d.addEventListener('DOMContentLoaded',add)})();`;
}

/** The button that opens the chat window inside the visitor's page. The chat itself runs in a frame from our address. */
export function chatWidgetScript(webchatUrl: string) {
  return `(function(){var d=document;function add(){if(d.getElementById('engine-chat-button'))return;var b=d.createElement('button'),f=null,open=false;b.id='engine-chat-button';b.type='button';b.textContent='Chat with us';b.setAttribute('aria-expanded','false');b.style.cssText='position:fixed;right:20px;bottom:20px;z-index:2147483001;background:#1f2937;color:#fff;border:0;cursor:pointer;font:600 15px/1 system-ui,Arial,sans-serif;padding:14px 20px;border-radius:999px;box-shadow:0 4px 14px rgba(0,0,0,.25)';b.onclick=function(){open=!open;if(!f){f=d.createElement('iframe');f.src=${JSON.stringify(webchatUrl)};f.title='Chat';f.style.cssText='position:fixed;right:20px;bottom:76px;z-index:2147483000;width:370px;max-width:calc(100vw - 40px);height:560px;max-height:calc(100vh - 100px);border:1px solid #d1d5db;border-radius:12px;background:#fff;box-shadow:0 8px 30px rgba(0,0,0,.25)';d.body.appendChild(f)}f.style.display=open?'block':'none';b.textContent=open?'Close chat':'Chat with us';b.setAttribute('aria-expanded',String(open))};d.body.appendChild(b)}if(d.body)add();else d.addEventListener('DOMContentLoaded',add)})();`;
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

/** Opening a website chat: who they are and their first message. */
export const webChatStartSchema = z
  .object({ name: z.string().trim().min(2, 'Please enter your name').max(100), message: z.string().trim().min(2, 'Please type a message').max(1_000), ...contactFields })
  .refine(reachable, 'Please enter a valid phone number (with country code if outside India) or email');
export const webChatMessageSchema = z.object({ message: z.string().trim().min(1).max(1_000) });
/** Messages one visitor may send in 24 hours */
export const WEBCHAT_DAILY_MESSAGES = 60;

/** Kept with a form enquiry; written only by our own public forms. */
export interface FormRaw {
  via: 'form';
  form: 'contact' | 'refer' | 'chat';
  whatsappOptIn?: boolean;
  referrer?: { name: string; phone: string };
}
