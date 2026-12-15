import type { PrismaClient } from '@appzeto/database';
import { eventRetryMinutes, eventSigningSecret, safePostJson, signEvent } from '@appzeto/shared';
import type { AiService } from '@appzeto/ai';
import type { Logger } from 'pino';

/** Posts waiting events to n8n. The id header lets the receiver ignore a repeat. */
export async function deliverEvents(deps: { prisma: PrismaClient; ai: AiService; log: Logger; encryptionKey: string }, post = safePostJson) {
  const { prisma } = deps;
  const out = { sent: 0, retry: 0, failed: 0 };
  const { url } = await deps.ai.settings.get('events.config');
  if (!url) return out;
  const due = await prisma.engineEvent.findMany({ where: { status: 'PENDING', nextAt: { lte: new Date() } }, orderBy: { createdAt: 'asc' }, take: 50 });
  const secret = eventSigningSecret(deps.encryptionKey);
  for (const e of due) {
    const body = JSON.stringify({ id: e.id, ...(e.payload as object) });
    const ts = String(Math.floor(Date.now() / 1000));
    let error: string | null = null;
    try {
      const status = await post(url, body, { 'x-engine-event': e.type, 'x-engine-event-id': e.id, 'x-engine-timestamp': ts, 'x-engine-signature': signEvent(secret, ts, body) });
      if (status < 200 || status >= 300) error = `The address answered ${status}`;
    } catch (err) {
      error = (err as Error).message;
    }
    const attempts = e.attempts + 1;
    const wait = error ? eventRetryMinutes(attempts) : null;
    await prisma.engineEvent.update({
      where: { id: e.id },
      data: error
        ? { attempts, lastError: error.slice(0, 300), ...(wait === null ? { status: 'FAILED' as const } : { nextAt: new Date(Date.now() + wait * 60_000) }) }
        : { attempts, status: 'SENT', sentAt: new Date(), lastError: null },
    });
    if (!error) out.sent++;
    else if (wait === null) out.failed++;
    else {
      out.retry++;
      break; // The address is down: the rest wait for the next run instead of timing out one by one.
    }
  }
  if (out.retry || out.failed) deps.log.warn(out, 'events not delivered');
  return out;
}

/** Delivered events are kept for 30 days. */
export const cleanEvents = (prisma: PrismaClient) => prisma.engineEvent.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 30 * 86_400_000) } } });
