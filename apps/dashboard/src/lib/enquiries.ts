/** Labels for enquiry sources (mirrors packages/shared/src/enquiries.ts). */
export const SOURCE_LABEL: Record<string, string> = {
  INDIAMART: 'IndiaMART',
  JUSTDIAL: 'Justdial',
  SULEKHA: 'Sulekha',
  WEBSITE: 'Website form',
  WEBHOOK: 'n8n / webhook',
  EMAIL: 'Email',
  MANUAL: 'Added by hand',
  WHATSAPP: 'WhatsApp chat',
  REFERRAL: 'Referral',
  WEBCHAT: 'Website chat',
};
export const PASTE_SOURCES = ['JUSTDIAL', 'SULEKHA', 'INDIAMART', 'EMAIL', 'MANUAL'] as const;
