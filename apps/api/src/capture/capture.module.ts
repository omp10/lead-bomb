import { createHash } from 'node:crypto';
import { Body, Controller, Get, Inject, Injectable, Module, Post, Res } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Prisma } from '@appzeto/database';
import { type ApiEnv, captureUrls, chatWidgetScript, contactFormSchema, type FormRaw, normalizePhone, referralFormSchema, whatsappChatUrl, widgetScript } from '@appzeto/shared';
import type { Response } from 'express';
import { Public } from '../common/auth.decorators';
import { esc, page } from '../common/public-page';
import { ENV } from '../config/env.module';
import { EnquiriesModule, EnquiriesService } from '../enquiries/enquiries.module';
import { PrismaService } from '../infra/prisma.service';
import { SettingsModule } from '../settings/settings.module';
import { SettingsService } from '../settings/settings.service';
import { WebChatModule } from './webchat.module';

/**
 * Public pages that let a buyer start the conversation: the WhatsApp chat link (button and QR
 * code), the script for the floating button, an enquiry form and a referral form. Entries go
 * through the same enquiry path as IndiaMART. Everything typed here is untrusted.
 */
type Form = 'contact' | 'refer';
type Values = Record<string, unknown>;

const input = (v: Values, name: string, label: string, o: { type?: string; hint?: string; required?: boolean; area?: boolean; max: number }) => {
  const value = typeof v[name] === 'string' ? esc((v[name] as string).slice(0, o.max)) : '';
  const attrs = `id="${name}" name="${name}" maxlength="${o.max}"${o.required ? ' required' : ''}`;
  return `<label for="${name}">${label}${o.hint ? ` <small>${o.hint}</small>` : ''}</label>${o.area ? `<textarea ${attrs} rows="4">${value}</textarea>` : `<input ${attrs} type="${o.type ?? 'text'}" value="${value}">`}`;
};

@Injectable()
export class CaptureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly enquiries: EnquiriesService,
    @Inject(ENV) private readonly env: ApiEnv,
  ) {}

  config() {
    return this.settings.get('capture.config');
  }

  /** Where the chat link and QR code lead: WhatsApp, else the chat window, else the form. */
  async chatTarget() {
    const cfg = await this.config();
    const urls = captureUrls(this.env.API_PUBLIC_URL);
    return whatsappChatUrl(cfg) ?? (cfg.webChat ? urls.webchat : cfg.contactForm ? urls.contact : null);
  }

  async widget() {
    const cfg = await this.config();
    if (cfg.webChat) return chatWidgetScript(captureUrls(this.env.API_PUBLIC_URL).webchat);
    if (!cfg.whatsappNumber && !cfg.contactForm) return '/* chat button is off */';
    return widgetScript(captureUrls(this.env.API_PUBLIC_URL).chat, Boolean(cfg.whatsappNumber));
  }

  async form(kind: Form, values: Values = {}, error?: string) {
    const cfg = await this.config();
    if (!(kind === 'contact' ? cfg.contactForm : cfg.referralForm)) return this.notFound();
    const plainName = (await this.settings.get('company.profile')).name;
    const name = esc(plainName);
    const trap = '<div class="hp" aria-hidden="true"><label for="website2">Leave this empty</label><input id="website2" name="website2" tabindex="-1" autocomplete="off"></div>';
    const err = error ? `<p class="err" role="alert">${esc(error)}</p>` : '';
    const shared = (whose: string) =>
      input(values, 'phone', `${whose} phone`, { type: 'tel', hint: 'with country code if outside India', max: 40 }) +
      input(values, 'email', `${whose} email`, { type: 'email', hint: 'phone or email is enough', max: 254 }) +
      input(values, 'company', 'Company', { hint: 'optional', max: 150 }) +
      input(values, 'city', 'City', { hint: 'optional', max: 80 });
    if (kind === 'contact') {
      return {
        status: error ? 400 : 200,
        html: page(
          `Contact ${plainName}`,
          `${err}<form method="post">${input(values, 'name', 'Your name', { required: true, max: 100 })}${shared('Your')}${input(values, 'need', 'What do you need?', { required: true, area: true, max: 2_000 })}
<label class="check"><input type="checkbox" name="whatsapp" value="yes"${values.whatsapp ? ' checked' : ''}> <span>${name} may message me on WhatsApp about this</span></label>${trap}<button type="submit">Send</button></form>
<p class="note">${name} will use these details to contact you about your enquiry.</p>`,
        ),
      };
    }
    return {
      status: error ? 400 : 200,
      html: page(
        'Refer someone',
        `${err}<p>Know someone who could use ${name}? Tell us and we will get in touch with them.</p>${cfg.referralReward ? `<p><strong>${esc(cfg.referralReward)}</strong></p>` : ''}
<form method="post">${input(values, 'yourName', 'Your name', { required: true, max: 100 })}${input(values, 'yourPhone', 'Your phone', { type: 'tel', required: true, max: 40 })}${input(values, 'name', "Your friend's name", { required: true, max: 100 })}${shared("Friend's")}${input(values, 'need', 'What do they need?', { required: true, area: true, max: 2_000 })}
<label class="check"><input type="checkbox" name="agreed" value="yes" required${values.agreed === 'yes' ? ' checked' : ''}> <span>They agreed that ${name} may contact them</span></label>${trap}<button type="submit">Send</button></form>
<p class="note">We tell your friend that you referred them.</p>`,
      ),
    };
  }

  async submit(kind: Form, body: unknown) {
    const values = (body && typeof body === 'object' ? body : {}) as Values;
    const cfg = await this.config();
    if (!(kind === 'contact' ? cfg.contactForm : cfg.referralForm)) return this.notFound();
    const thanks = { status: 200, html: page('Thank you', `<p>${kind === 'contact' ? 'We have your message and will contact you soon.' : 'We will contact them soon. Thanks for the introduction.'}</p>`) };
    // Bots fill in the hidden field: they get the same answer and nothing is stored.
    if (values.website2) return thanks;

    const fail = (issues: { path: PropertyKey[]; message: string }[]) => {
      const own = issues.find((i) => i.path[0] !== 'email');
      return this.form(kind, values, own?.message ?? 'Please check the email address');
    };
    let data: { name: string; company: string; city: string; need: string; phone: string; email: string };
    const raw: FormRaw = { via: 'form', form: kind };
    if (kind === 'contact') {
      const p = contactFormSchema.safeParse(values);
      if (!p.success) return fail(p.error.issues);
      data = p.data;
      raw.whatsappOptIn = p.data.whatsapp === 'yes';
    } else {
      const p = referralFormSchema.safeParse(values);
      if (!p.success) return fail(p.error.issues);
      data = p.data;
      raw.referrer = { name: p.data.yourName, phone: normalizePhone(p.data.yourPhone)! };
    }
    const today = await this.prisma.db.enquiry.count({ where: { createdAt: { gte: new Date(Date.now() - 86_400_000) }, raw: { path: ['via'], equals: 'form' } } });
    if (today >= cfg.dailyFormLimit) return { status: 429, html: page('Please try again tomorrow', '<p>We have received a lot of messages today.</p>') };

    const phone = normalizePhone(data.phone);
    // The same entry sent twice (a double click, the back button) counts once.
    const externalId = `form-${createHash('sha256').update(JSON.stringify([kind, phone, data.email.toLowerCase(), data.need])).digest('hex').slice(0, 32)}`;
    await this.enquiries.receive({
      source: kind === 'contact' ? 'WEBSITE' : 'REFERRAL',
      externalId,
      raw: raw as unknown as Prisma.InputJsonValue,
      name: data.name,
      company: data.company || null,
      email: data.email || null,
      phone,
      city: data.city || null,
      message: kind === 'contact' ? data.need : `${data.need}\n(Referred by ${raw.referrer!.name})`,
    });
    return thanks;
  }

  private notFound() {
    return { status: 404, html: page('Page not found', '<p>This page is not available.</p>') };
  }
}

@Public()
@Controller('p')
export class CaptureController {
  constructor(private readonly capture: CaptureService) {}

  private send(res: Response, r: { status: number; html: string }) {
    res.status(r.status).type('html').setHeader('Cache-Control', 'no-store').setHeader('X-Robots-Tag', 'noindex').send(r.html);
  }

  @SkipThrottle()
  @Get('widget.js')
  async widget(@Res() res: Response) {
    // Loaded by other websites, so it must be allowed across origins.
    res.type('application/javascript').setHeader('Cross-Origin-Resource-Policy', 'cross-origin').setHeader('Cache-Control', 'public, max-age=300').send(await this.capture.widget());
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('chat')
  async chat(@Res() res: Response) {
    const url = await this.capture.chatTarget();
    res.setHeader('Cache-Control', 'no-store');
    if (!url) return this.send(res, { status: 404, html: page('Page not found', '<p>This page is not available.</p>') });
    res.redirect(302, url);
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('contact')
  async contact(@Res() res: Response) {
    this.send(res, await this.capture.form('contact'));
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('refer')
  async refer(@Res() res: Response) {
    this.send(res, await this.capture.form('refer'));
  }

  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post('contact')
  async postContact(@Body() body: unknown, @Res() res: Response) {
    this.send(res, await this.capture.submit('contact', body));
  }

  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Post('refer')
  async postRefer(@Body() body: unknown, @Res() res: Response) {
    this.send(res, await this.capture.submit('refer', body));
  }
}

@Module({ imports: [EnquiriesModule, SettingsModule, WebChatModule], controllers: [CaptureController], providers: [CaptureService] })
export class CaptureModule {}
