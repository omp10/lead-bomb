/**
 * BullMQ queue names and defaults. One queue per pipeline step so each can have
 * its own concurrency, rate limit and retry policy.
 */
export const QUEUES = {
  CONVERSATION_INBOUND: 'conversation-inbound',
  OUTREACH: 'outreach',
  MEETING: 'meeting',
  FOLLOW_UP: 'follow-up',
  QUALIFICATION: 'qualification',
  RESEARCH: 'research',
  BROWSER: 'browser',
  AUDIT: 'audit',
  DISCOVERY: 'discovery',
  DOCUMENT_PROCESSING: 'document-processing',
  EMBEDDING: 'embedding',
  SYSTEM: 'system',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];
export const ALL_QUEUES: QueueName[] = Object.values(QUEUES);

/**
 * BullMQ priority: lower number = higher priority (1 is highest).
 * Prospect conversations always jump ahead of background research.
 */
export const JOB_PRIORITY = {
  CONVERSATION: 1,
  MEETING: 2,
  OUTREACH: 3,
  FOLLOW_UP: 4,
  QUALIFICATION: 5,
  RESEARCH: 10,
  AUDIT: 12,
  DISCOVERY: 20,
  MAINTENANCE: 50,
} as const;

/** Per-queue worker concurrency defaults, sized for a 4 vCPU / 8 GB VPS. */
export const QUEUE_CONCURRENCY: Record<QueueName, number> = {
  'conversation-inbound': 4,
  outreach: 2,
  meeting: 2,
  'follow-up': 2,
  qualification: 2,
  research: 2,
  browser: 2,
  audit: 1,
  discovery: 1,
  'document-processing': 1,
  embedding: 2,
  system: 1,
};

export const DEFAULT_JOB_OPTIONS = {
  attempts: 4,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: { age: 7 * 24 * 3600, count: 5_000 },
  // Failed jobs are kept (dead-letter) for inspection in the agent control centre.
  removeOnFail: { age: 30 * 24 * 3600 },
};

/** Redis pub/sub channel the worker uses to push live events to the API (→ Socket.IO). */
export const LIVE_EVENTS_CHANNEL = 'appzeto:live-events';
