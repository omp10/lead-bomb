import { z } from 'zod';
import { inSendWindow } from './outreach';

/* ───────────── Providers ───────────── */

export const WHATSAPP_PROVIDERS = ['meta', 'wati', 'aisensy'] as const;
export type WhatsAppProvider = (typeof WHATSAPP_PROVIDERS)[number];
/** Who can carry a two-way chat through a documented API. AiSensy publishes templates only. */
export const PROVIDER_CHATS: Record<WhatsAppProvider, boolean> = { meta: true, wati: true, aisensy: false };
export const PROVIDER_NAME: Record<WhatsAppProvider, string> = { meta: 'Meta Cloud API', wati: 'WATI', aisensy: 'AiSensy' };

export const whatsappConfigSchema = z.object({
  /** Templates per day over all campaigns and calls. A new Meta number may reach 250 people in 24 hours. */
  dailyTemplateLimit: z.number().int().min(0).max(100_000).default(100),
  /** Campaign messages handed to the sender per minute. */
  perMinute: z.number().int().min(1).max(600).default(20),
  /** A person gets at most one campaign template in this many days. */
  minDaysBetweenTemplates: z.number().int().min(1).max(90).default(7),
  /** Loop guard for a chat the AI handles alone; a person is asked to step in after this many replies in 24 hours. */
  maxAiRepliesPerChatPerDay: z.number().int().min(1).max(100).default(30),
  /** One AI message when a chat goes quiet, while the 24-hour window is still open. */
  quietChatFollowUp: z.boolean().default(true),
  /** A campaign pauses itself when this share of its people asked to stop (counted from 20 sent). */
  pauseAtStopRate: z.number().min(0.01).max(1).default(0.05),
});
export type WhatsAppConfig = z.infer<typeof whatsappConfigSchema>;

/* ───────────── Templates ───────────── */

/** What a template blank can be filled with. "text:…" is fixed text. */
export const TEMPLATE_FIELDS = {
  first_name: 'First name',
  company_name: 'Business name',
  city: 'City',
  product: 'Product we offer',
  our_company: 'Our company name',
} as const;
export type TemplateField = keyof typeof TEMPLATE_FIELDS;
export const templateVariableSchema = z.string().max(300).refine((v) => v in TEMPLATE_FIELDS || (v.startsWith('text:') && v.slice(5).trim().length > 0), 'Choose what fills this blank');

export interface TemplateFacts {
  fullName?: string | null;
  companyName: string;
  city?: string | null;
  product?: string | null;
  ourCompany: string;
}

/** The blanks of a template body in order: {{1}} {{2}} or {{first_name}}. */
export function templateBlanks(body: string): string[] {
  const names = [...new Set([...body.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].map((m) => m[1]!))];
  return names.every((n) => /^\d+$/.test(n)) ? names.sort((a, b) => Number(a) - Number(b)) : names;
}

/** Values in the order of the blanks. WhatsApp refuses empty values, line breaks and long runs of spaces. */
export function templateValues(variables: string[], f: TemplateFacts): string[] {
  const fill: Record<TemplateField, string> = {
    first_name: f.fullName?.trim().split(/\s+/)[0] || 'there',
    company_name: f.companyName,
    city: f.city?.trim() || 'your city',
    product: f.product?.trim() || 'our apps and websites',
    our_company: f.ourCompany,
  };
  return variables.map((v) => (v.startsWith('text:') ? v.slice(5) : (fill[v as TemplateField] ?? '')).replace(/\s+/g, ' ').trim().slice(0, 300) || '-');
}

export function renderTemplate(body: string, blanks: string[], values: string[]): string {
  return body.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (all, name: string) => values[blanks.indexOf(name)] ?? all);
}

/** Stored on the message (meta.template): exactly what the provider is asked to send. */
export interface TemplateSend {
  name: string;
  language: string;
  params: string[];
  /** Blank names, for templates with named blanks */
  names?: string[];
}

/* ───────────── Consent ───────────── */

/** How a person agreed. Bought or scraped lists have no entry on purpose. */
export const OPT_IN_METHODS = {
  phone_call: 'Agreed on a phone call',
  in_person: 'Agreed in person or at an event',
  web_form: 'Ticked WhatsApp on a form',
  ad_form: 'Agreed in a Facebook or Instagram lead form',
  existing_customer: 'Existing customer who agreed to WhatsApp messages',
} as const;
export type OptInMethod = keyof typeof OPT_IN_METHODS;

/* ───────────── Delivery errors ───────────── */

/** They told WhatsApp to stop marketing from us: never message them again. */
const STOPPED_CODES = new Set(['131050']);
/** The account or the template is in trouble: more sending makes it worse. */
const HALT_CODES: Record<string, string> = {
  '368': 'WhatsApp has restricted this account',
  '131031': 'WhatsApp has locked this account',
  '131048': 'WhatsApp limited this number because people blocked or reported it',
  '131064': 'WhatsApp restricted this template',
  '132000': 'The blanks do not match the template',
  '132001': 'The template does not exist in this language or is not approved',
  '132015': 'WhatsApp paused this template because of low quality',
  '132016': 'WhatsApp switched this template off because of low quality',
};
/** Too fast: the same request works later. */
const SLOW_DOWN_CODES = new Set(['4', '80007', '130429', '131056', '131057']);

export function whatsappErrorAction(code: string | null | undefined): { kind: 'stopped' } | { kind: 'halt'; reason: string } | { kind: 'slow_down' } | { kind: 'none' } {
  if (!code) return { kind: 'none' };
  if (STOPPED_CODES.has(code)) return { kind: 'stopped' };
  if (HALT_CODES[code]) return { kind: 'halt', reason: HALT_CODES[code] };
  if (SLOW_DOWN_CODES.has(code)) return { kind: 'slow_down' };
  return { kind: 'none' };
}

/* ───────────── Quiet-chat follow-up ───────────── */

/**
 * When to write once more in a chat that went quiet: the last moment in working hours that is 3 to
 * 22 hours after their message, so it stays free-form. Null when working hours never fall in there.
 */
export function quietChatAt(lastInboundAt: Date, w: { timezone: string; days: number[]; startHour: number; endHour: number }, now = new Date()): Date | null {
  const step = 30 * 60_000;
  for (let t = lastInboundAt.getTime() + 22 * 3_600_000; t >= Math.max(lastInboundAt.getTime() + 3 * 3_600_000, now.getTime()); t -= step) {
    if (inSendWindow(w, new Date(t))) return new Date(t);
  }
  return null;
}

/** The first website address a person wrote, as an https address; mail and social addresses are not their website. */
export function websiteInText(text: string): string | null {
  const NOT_A_SITE = /(^|\.)(facebook|fb|instagram|linkedin|youtube|youtu|twitter|x|whatsapp|wa|google|goo|gmail|yahoo|outlook|hotmail|justdial|indiamart|sulekha|zomato|swiggy|bit)\.(com|in|me|be|gl|ly|co\.in)$/;
  for (const m of text.matchAll(/(?<![@\w.-])(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|in|co|net|org|io|app|shop|store|online|biz|info|ae|sa|uk|us|ca|au|website|site|tech|travel|clinic|restaurant|cafe)(?:\.[a-z]{2})?)(?![\w@-])/gi)) {
    const host = m[1]!.toLowerCase().replace(/^www\./, '');
    if (!NOT_A_SITE.test(host)) return `https://${host}/`;
  }
  return null;
}

/* ───────────── Who answers ───────────── */

const HOLDING_REPLY_OK = new Set([
  'interested', 'question', 'meeting_request', 'reschedule', 'cancel_meeting', 'pricing_question', 'negotiation',
  'objection', 'angry', 'wants_human', 'wrong_person', 'other',
]);

/**
 * Whether an AI answer must wait for a person. In a WhatsApp chat a safe answer ("the team will send
 * you the price") goes out at once even when a person is needed afterwards; anything that broke a
 * rule (such as a price nobody approved), is uncertain, or is about law still waits.
 */
export function replyNeedsPerson(p: { channel: string; intent: string; reasons: number; blocked: boolean; hasReply: boolean }): boolean {
  if (!p.reasons) return false;
  return !(p.channel === 'WHATSAPP' && !p.blocked && p.hasReply && HOLDING_REPLY_OK.has(p.intent));
}

/** Whether the AI leaves the chat to a person from here on. On WhatsApp an annoyed message alone does not end the AI's part. */
export function handsChatToPerson(channel: string, intent: string): boolean {
  if (intent === 'angry') return channel !== 'WHATSAPP';
  return intent === 'legal' || intent === 'wants_human';
}
