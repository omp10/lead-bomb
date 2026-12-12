import type { PrismaClient } from '@appzeto/database';
import {
  CALENDAR_SCOPES,
  type CalendarProvider,
  type EmailChannel,
  GoogleCalendarProvider,
  MockCalendarProvider,
  GmailChannel,
  MockEmailChannel,
  MockWhatsAppChannel,
  WhatsAppCloudChannel,
  type WhatsAppChannel,
} from '@appzeto/integrations';
import { decryptSecret, type WorkerEnv } from '@appzeto/shared';

export class ChannelNotConnectedError extends Error {}

/**
 * Resolves the live channel adapters. Real adapters when credentials exist; the labelled
 * mock when CHANNELS_MOCK=true, or outside production when nothing is connected. In
 * production a missing channel is an error: messages are never silently "sent" to a mock.
 */
export class ChannelProvider {
  private cache?: { at: number; email: EmailChannel | null; gmail: GmailChannel | null };

  constructor(
    private readonly prisma: PrismaClient,
    private readonly env: WorkerEnv,
  ) {}

  private mockAllowed() {
    return this.env.CHANNELS_MOCK || this.env.NODE_ENV !== 'production';
  }

  /** The connected Gmail mailbox, or null. */
  async gmail(): Promise<GmailChannel | null> {
    if (this.cache && Date.now() - this.cache.at < 60_000) return this.cache.gmail;
    let gmail: GmailChannel | null = null;
    if (!this.env.CHANNELS_MOCK && this.env.GOOGLE_CLIENT_ID && this.env.GOOGLE_CLIENT_SECRET) {
      const cred = await this.prisma.integrationCredential.findUnique({ where: { provider_label: { provider: 'GOOGLE_WORKSPACE', label: 'default' } } });
      if (cred && cred.status === 'CONNECTED') {
        const data = JSON.parse(decryptSecret(cred.encryptedData, this.env.ENCRYPTION_KEY)) as { refreshToken: string };
        const email = (cred.publicInfo as { email?: string } | null)?.email;
        if (email) gmail = new GmailChannel({ clientId: this.env.GOOGLE_CLIENT_ID, clientSecret: this.env.GOOGLE_CLIENT_SECRET, refreshToken: data.refreshToken }, email);
      }
    }
    this.cache = { at: Date.now(), gmail, email: gmail ?? (this.mockAllowed() ? new MockEmailChannel() : null) };
    return gmail;
  }

  async email(): Promise<EmailChannel> {
    await this.gmail();
    if (!this.cache!.email) throw new ChannelNotConnectedError('Email is not connected (Settings → Integrations → Google).');
    return this.cache!.email;
  }

  whatsapp(): WhatsAppChannel {
    const e = this.env;
    if (!e.CHANNELS_MOCK && e.WHATSAPP_PHONE_NUMBER_ID && e.WHATSAPP_ACCESS_TOKEN && e.WHATSAPP_GRAPH_API_VERSION) {
      return new WhatsAppCloudChannel({ phoneNumberId: e.WHATSAPP_PHONE_NUMBER_ID, accessToken: e.WHATSAPP_ACCESS_TOKEN, graphVersion: e.WHATSAPP_GRAPH_API_VERSION });
    }
    if (this.mockAllowed()) return new MockWhatsAppChannel();
    throw new ChannelNotConnectedError('WhatsApp is not configured (WHATSAPP_* environment variables).');
  }

  /**
   * Google Calendar of the connected account when its grant includes the calendar scopes;
   * the labelled mock outside production; otherwise an error.
   */
  async calendar(calendarId: string): Promise<CalendarProvider> {
    if (!this.env.CHANNELS_MOCK && this.env.GOOGLE_CLIENT_ID && this.env.GOOGLE_CLIENT_SECRET) {
      const cred = await this.prisma.integrationCredential.findUnique({ where: { provider_label: { provider: 'GOOGLE_WORKSPACE', label: 'default' } } });
      if (cred && cred.status === 'CONNECTED' && CALENDAR_SCOPES.every((s) => cred.scopes.includes(s))) {
        const data = JSON.parse(decryptSecret(cred.encryptedData, this.env.ENCRYPTION_KEY)) as { refreshToken: string };
        return new GoogleCalendarProvider({ clientId: this.env.GOOGLE_CLIENT_ID, clientSecret: this.env.GOOGLE_CLIENT_SECRET, refreshToken: data.refreshToken }, calendarId);
      }
    }
    if (this.mockAllowed()) return new MockCalendarProvider();
    throw new ChannelNotConnectedError('Google Calendar is not connected (reconnect Google to grant calendar access).');
  }

  invalidate() {
    this.cache = undefined;
  }
}
