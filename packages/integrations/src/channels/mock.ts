import { randomUUID } from 'node:crypto';
import { buildMime, type EmailChannel, type OutboundEmail, type SendResult, type WhatsAppChannel } from './types';

/**
 * DEVELOPMENT MOCK — nothing is delivered. Used when no Gmail/WhatsApp credentials are
 * connected (or CHANNELS_MOCK=true). Messages are recorded as sent with `mock-` ids and the
 * UI labels them; replies can be simulated with the dev-only API endpoint.
 */
export class MockEmailChannel implements EmailChannel {
  readonly isMock = true;
  readonly address = 'mock-outbox@appzeto.invalid';

  async send(m: OutboundEmail): Promise<SendResult> {
    // Build the MIME anyway so header encoding is exercised exactly as in production.
    const { messageId } = buildMime(m, this.address, 'appzeto.invalid');
    return { externalId: `mock-${randomUUID()}`, threadId: m.threadId ?? `mock-thread-${randomUUID()}`, rfcMessageId: messageId, isMock: true };
  }
}

export class MockWhatsAppChannel implements WhatsAppChannel {
  readonly isMock = true;
  async sendText() {
    return { externalId: `mock-wamid-${randomUUID()}`, isMock: true };
  }
  async sendMedia() {
    return { externalId: `mock-wamid-${randomUUID()}`, isMock: true };
  }
  async sendTemplate() {
    return { externalId: `mock-wamid-${randomUUID()}`, isMock: true };
  }
}
