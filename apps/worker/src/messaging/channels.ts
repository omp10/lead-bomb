import type { PrismaClient } from '@appzeto/database';
import {
  CALENDAR_SCOPES,
  type CalendarProvider,
  type EmailChannel,
  GoogleCalendarProvider,
  MockCalendarProvider,
  GmailChannel,
  MailboxChannel,
  MockEmailChannel,
  AiSensyChannel,
  MockWhatsAppChannel,
  WatiChannel,
  WhatsAppCloudChannel,
  type WhatsAppChannel,
} from '@appzeto/integrations';
import { decryptSecret, parseSetting, PROVIDER_NAME, SETTINGS, type WhatsAppProvider, type WorkerEnv } from '@appzeto/shared';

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

  /** The mailbox set on the server (Hostinger), or null. */
  mailbox(): MailboxChannel | null {
    const e = this.env;
    if (e.CHANNELS_MOCK || !e.MAILBOX_ADDRESS || !e.MAILBOX_PASSWORD_BASE64) return null;
    return new MailboxChannel({ address: e.MAILBOX_ADDRESS, password: Buffer.from(e.MAILBOX_PASSWORD_BASE64, 'base64').toString('utf8'), smtpHost: e.MAILBOX_SMTP_HOST, imapHost: e.MAILBOX_IMAP_HOST });
  }

  /** Where client emails go out: the mailbox when set, otherwise Gmail. */
  async email(): Promise<EmailChannel> {
    const mailbox = this.mailbox();
    if (mailbox) return mailbox;
    await this.gmail();
    if (!this.cache!.email) throw new ChannelNotConnectedError('Email is not connected (Setup → Integrations).');
    return this.cache!.email;
  }

  private waProvider?: { at: number; provider: WhatsAppProvider };

  /** The provider chosen in Settings → Integrations (cached for a minute). */
  async whatsappProvider(): Promise<WhatsAppProvider> {
    if (this.waProvider && Date.now() - this.waProvider.at < 60_000) return this.waProvider.provider;
    let provider = SETTINGS['channels.whatsapp'].default.provider;
    const stored = await this.prisma.systemSetting.findUnique({ where: { key: 'channels.whatsapp' } }).catch(() => null);
    try {
      if (stored) provider = parseSetting('channels.whatsapp', stored.value).provider;
    } catch {
      // keep the default
    }
    this.waProvider = { at: Date.now(), provider };
    return provider;
  }

  /** WhatsApp through the chosen provider; the labelled mock outside production when it has no credentials. */
  async whatsapp(): Promise<WhatsAppChannel> {
    const e = this.env;
    const provider = await this.whatsappProvider();
    if (!e.CHANNELS_MOCK && provider === 'aisensy' && e.AISENSY_API_KEY) return new AiSensyChannel({ apiKey: e.AISENSY_API_KEY });
    if (!e.CHANNELS_MOCK && provider === 'wati' && e.WATI_API_URL && e.WATI_API_TOKEN) return new WatiChannel({ baseUrl: e.WATI_API_URL, token: e.WATI_API_TOKEN });
    if (!e.CHANNELS_MOCK && provider === 'meta' && e.WHATSAPP_PHONE_NUMBER_ID && e.WHATSAPP_ACCESS_TOKEN && e.WHATSAPP_GRAPH_API_VERSION) {
      return new WhatsAppCloudChannel({ phoneNumberId: e.WHATSAPP_PHONE_NUMBER_ID, accessToken: e.WHATSAPP_ACCESS_TOKEN, graphVersion: e.WHATSAPP_GRAPH_API_VERSION });
    }
    if (this.mockAllowed()) return new MockWhatsAppChannel();
    throw new ChannelNotConnectedError(`WhatsApp via ${PROVIDER_NAME[provider]} is not connected (Setup → Integrations).`);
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
