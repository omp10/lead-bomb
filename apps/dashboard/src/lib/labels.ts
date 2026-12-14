import type { Tone } from '@/components/ui';

export const STAGES = ['NEW', 'RESEARCHING', 'QUALIFIED', 'UNQUALIFIED', 'CONTACTED', 'ENGAGED', 'NURTURING', 'MEETING_BOOKED', 'CONVERTED', 'LOST', 'DISQUALIFIED'] as const;
export const TEMPERATURES = ['HOT', 'WARM', 'NORMAL', 'COLD', 'UNSCORED'] as const;

const STAGE_TONE: Record<string, Tone> = {
  NEW: 'gray', RESEARCHING: 'blue', QUALIFIED: 'violet', UNQUALIFIED: 'gray', CONTACTED: 'blue', ENGAGED: 'amber',
  NURTURING: 'gray', MEETING_BOOKED: 'green', CONVERTED: 'green', LOST: 'red', DISQUALIFIED: 'red',
};
const TEMP_TONE: Record<string, Tone> = { HOT: 'red', WARM: 'amber', NORMAL: 'blue', COLD: 'gray', UNSCORED: 'gray' };
const STATUS_TONE: Record<string, Tone> = {
  PENDING: 'amber', APPROVED: 'green', REJECTED: 'red', EXPIRED: 'gray', CANCELLED: 'gray',
  QUEUED: 'gray', RUNNING: 'blue', SUCCEEDED: 'green', FAILED: 'red', SKIPPED: 'gray',
  DRAFT: 'gray', PENDING_APPROVAL: 'amber', SENT: 'green', DELIVERED: 'green', READ: 'green',
  PROPOSED: 'amber', CONFIRMED: 'green', RESCHEDULED: 'blue', COMPLETED: 'green', NO_SHOW: 'red',
  ACTIVE: 'green', PAUSED: 'amber', ARCHIVED: 'gray', READY: 'green', PROCESSING: 'blue',
  OPEN: 'blue', WAITING_PROSPECT: 'gray', WAITING_US: 'amber', CLOSED: 'gray', SCHEDULED: 'blue',
  AI: 'violet', HUMAN: 'amber', CONNECTED: 'green', ERROR: 'red', REVOKED: 'gray',
  CRITICAL: 'red', HIGH: 'red', MEDIUM: 'amber', LOW: 'blue', INFO: 'gray',
};

export const stageTone = (s: string) => STAGE_TONE[s] ?? 'gray';
export const tempTone = (s: string) => TEMP_TONE[s] ?? 'gray';
export const statusTone = (s: string) => STATUS_TONE[s] ?? 'gray';
/** Words that keep their own spelling inside an otherwise sentence-case label. */
const SPECIAL: Record<string, string> = { seo: 'SEO', ai: 'AI', api: 'API', csv: 'CSV', url: 'URL', pdf: 'PDF', html: 'HTML', cta: 'CTA', whatsapp: 'WhatsApp', openai: 'OpenAI', gmail: 'Gmail', google: 'Google', brave: 'Brave', hunter: 'Hunter' };

/** "BRAVE_SEARCH" → "Brave search", "seo" → "SEO". */
export const label = (s: string | null | undefined) =>
  s
    ? s
        .replace(/[_.]/g, ' ')
        .toLowerCase()
        .replace(/^\w/, (c) => c.toUpperCase())
        .replace(/\b[a-z]+\b/gi, (w) => SPECIAL[w.toLowerCase()] ?? w)
    : '—';
