import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Body, ConflictException, Controller, Get, Headers, HttpCode, HttpException, Injectable, Module, NotFoundException, Post, Query, Req, Res, UnauthorizedException } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Prisma } from '@appzeto/database';
import { JOB_PRIORITY, type NormalizedInbound, normalizePhone, QUEUES, WEBCHAT_DAILY_MESSAGES, webChatMessageSchema, webChatStartSchema } from '@appzeto/shared';
import type { Request, Response } from 'express';
import { Public } from '../common/auth.decorators';
import { page } from '../common/public-page';
import { QueueService } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';
import { SettingsModule } from '../settings/settings.module';
import { SettingsService } from '../settings/settings.service';
import { webChatPage } from './webchat-page';

/**
 * The chat window on a website. A visitor gets a random token when the chat opens; only its hash
 * is stored, and it opens that one chat and nothing else. Messages take the same inbound path as
 * WhatsApp; replies are stored and the window fetches them. Everything typed here is untrusted.
 */
const WAIT_MS = 25_000;
const LOOK_EVERY_MS = 1_200;
/** Open windows that may wait for news at once; any more get an instant answer and ask again later. */
const MAX_WAITING = 150;
const DAY = 86_400_000;

const threadOf = (token: unknown) => {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new UnauthorizedException('Unknown chat');
  return createHash('sha256').update(token).digest('hex');
};

@Injectable()
export class WebChatService {
  private waiting = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly queues: QueueService,
  ) {}

  private async enabled() {
    const cfg = await this.settings.get('capture.config');
    if (!cfg.webChat) throw new NotFoundException('Chat is not available');
    return cfg;
  }

  async companyName() {
    await this.enabled();
    return (await this.settings.get('company.profile')).name;
  }

  async start(body: unknown) {
    const cfg = await this.enabled();
    const p = webChatStartSchema.safeParse(body);
    if (!p.success) {
      const own = p.error.issues.find((i) => i.path[0] !== 'email');
      throw new HttpException(own?.message ?? 'Please check the email address', 400);
    }
    const token = randomBytes(32).toString('base64url');
    // Bots fill in the hidden field: they get a chat that leads nowhere and nothing is stored.
    if ((body as { website2?: unknown }).website2) return { token, id: randomUUID() };
    const since = { gte: new Date(Date.now() - DAY) };
    const [chats, forms] = await Promise.all([
      this.prisma.db.webhookEvent.count({ where: { provider: 'WEBCHAT', eventType: 'webchat.start', receivedAt: since } }),
      this.prisma.db.enquiry.count({ where: { createdAt: since, source: { not: 'WEBCHAT' }, raw: { path: ['via'], equals: 'form' } } }),
    ]);
    if (chats + forms >= cfg.dailyFormLimit) throw new HttpException('We have received a lot of messages today. Please try again tomorrow.', 429);
    const phone = normalizePhone(p.data.phone);
    const email = p.data.email || null;
    const thread = threadOf(token);
    // One start event per chat: its id is how we recognise the chat before the worker has created it.
    const id = await this.store('webchat.start', `web-${thread}`, thread, p.data.message, { name: p.data.name, from: phone ?? email!, visitor: { phone, email } });
    return { token, id };
  }

  async send(token: unknown, body: unknown) {
    await this.enabled();
    const thread = threadOf(token);
    const p = webChatMessageSchema.safeParse(body);
    if (!p.success) throw new HttpException('Please type a message of at most 1,000 characters', 400);
    const conv = await this.find(thread);
    if (conv?.status === 'CLOSED') throw new ConflictException('This chat has ended');
    const today = await this.prisma.db.webhookEvent.count({ where: { provider: 'WEBCHAT', receivedAt: { gte: new Date(Date.now() - DAY) }, payload: { path: ['threadId'], equals: thread } } });
    if (today >= WEBCHAT_DAILY_MESSAGES) throw new HttpException('You have reached the message limit for today. Our team will contact you.', 429);
    return { id: await this.store('webchat.message', `web-${randomUUID()}`, thread, p.data.message, { name: null, from: 'website visitor' }) };
  }

  /** The chat so far. Waits for news while nothing differs from what the window already shows. */
  async messages(token: unknown, seen: string, gone: () => boolean) {
    await this.enabled();
    const thread = threadOf(token);
    const until = Date.now() + WAIT_MS;
    let view = await this.view(thread);
    if (!seen || view.version !== seen || this.waiting >= MAX_WAITING) return view;
    this.waiting++;
    try {
      while (view.version === seen && Date.now() < until && !gone()) {
        await new Promise((r) => setTimeout(r, LOOK_EVERY_MS));
        view = await this.view(thread);
      }
      return view;
    } finally {
      this.waiting--;
    }
  }

  private async find(thread: string) {
    const conv = await this.prisma.db.conversation.findUnique({ where: { channel_externalThreadId: { channel: 'WEBCHAT', externalThreadId: thread } }, select: { id: true, status: true, mode: true } });
    if (!conv && !(await this.prisma.db.webhookEvent.findUnique({ where: { provider_externalId: { provider: 'WEBCHAT', externalId: `web-${thread}` } }, select: { id: true } }))) throw new UnauthorizedException('Unknown chat');
    return conv;
  }

  private async view(thread: string) {
    const conv = await this.find(thread);
    const rows = conv
      ? await this.prisma.db.message.findMany({
          // Drafts, rejected text and messages waiting for approval never leave the server.
          where: { conversationId: conv.id, OR: [{ direction: 'INBOUND' }, { direction: 'OUTBOUND', status: { in: ['SENT', 'DELIVERED', 'READ'] } }] },
          orderBy: { createdAt: 'desc' },
          take: 100,
          select: { id: true, externalId: true, direction: true, authorType: true, body: true, sentAt: true, createdAt: true },
        })
      : [];
    // A reply approved later belongs where it arrived, not where it was drafted.
    const at = (m: (typeof rows)[number]) => (m.direction === 'OUTBOUND' ? (m.sentAt ?? m.createdAt) : m.createdAt);
    const messages = rows
      .sort((a, b) => at(a).getTime() - at(b).getTime())
      .map((m) => ({ id: m.direction === 'INBOUND' ? (m.externalId ?? m.id) : m.id, from: m.direction === 'INBOUND' ? 'you' : m.authorType === 'HUMAN' ? 'person' : 'assistant', text: m.body, at: at(m).toISOString() }));
    const closed = conv?.status === 'CLOSED';
    const version = createHash('sha256').update(JSON.stringify([closed, conv?.mode, messages.map((m) => m.id)])).digest('hex').slice(0, 16);
    return { version, closed, person: conv ? conv.mode !== 'AI' : false, messages };
  }

  private async store(eventType: string, externalId: string, thread: string, text: string, o: { name: string | null; from: string; visitor?: NormalizedInbound['visitor'] }) {
    const payload: NormalizedInbound = {
      channel: 'WEBCHAT', externalId, threadId: thread, from: o.from, fromName: o.name, subject: null, text, rfcMessageId: null, references: [], headers: {},
      receivedAt: new Date().toISOString(), isMock: false, ...(o.visitor ? { visitor: o.visitor } : {}),
    };
    const ev = await this.prisma.db.webhookEvent.create({ data: { provider: 'WEBCHAT', externalId, eventType, signatureValid: true, payload: payload as unknown as Prisma.InputJsonValue } });
    await this.queues.get(QUEUES.CONVERSATION_INBOUND).add('inbound', { webhookEventId: ev.id }, { jobId: `inbound-${ev.id}`, priority: JOB_PRIORITY.CONVERSATION });
    return externalId;
  }
}

@Public()
@Controller('p/webchat')
export class WebChatController {
  constructor(private readonly chat: WebChatService) {}

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get()
  async window(@Res() res: Response) {
    const nonce = randomBytes(16).toString('base64');
    res.type('html').setHeader('Cache-Control', 'no-store').setHeader('X-Robots-Tag', 'noindex');
    let name: string;
    try {
      name = await this.chat.companyName();
    } catch {
      res.status(404).send(page('Page not found', '<p>This page is not available.</p>'));
      return;
    }
    // Shown inside other websites on purpose. It holds no login, so there is nothing to trick a visitor into clicking.
    res.removeHeader('X-Frame-Options');
    res
      .setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
      .setHeader('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors *`)
      .send(webChatPage(name, nonce));
  }

  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post('start')
  @HttpCode(200)
  start(@Body() body: unknown) {
    return this.chat.start(body && typeof body === 'object' ? body : {});
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('send')
  @HttpCode(200)
  send(@Headers('x-chat-token') token: unknown, @Body() body: unknown) {
    return this.chat.send(token, body);
  }

  /** Not counted per minute: Nginx limits it, and each call needs a valid chat. */
  @SkipThrottle()
  @Get('messages')
  async messages(@Headers('x-chat-token') token: unknown, @Query('seen') seen: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    let gone = false;
    req.on('close', () => (gone = true));
    res.setHeader('Cache-Control', 'no-store');
    return this.chat.messages(token, typeof seen === 'string' ? seen : '', () => gone || res.destroyed);
  }
}

@Module({ imports: [SettingsModule], controllers: [WebChatController], providers: [WebChatService] })
export class WebChatModule {}
