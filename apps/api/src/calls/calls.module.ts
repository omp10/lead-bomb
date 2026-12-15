import { Body, ConflictException, Controller, Get, Injectable, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { findSuppression, Prisma, suppressContact } from '@appzeto/database';
import { countrySpellings, HOME_COUNTRY, JOB_PRIORITY, marketFor, parseSetting, PERMISSIONS, QUEUES, SETTINGS, type SettingKey, type SettingValue } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { onDesk } from '../common/desk';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPipe } from '../common/zod';
import { QueueService } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';

/**
 * Call list: leads we can only reach by phone (no email found), with a short briefing,
 * and one-click outcomes. "Agreed to WhatsApp" records the consent the person gave on the
 * call and sends the approved opening template, through Meta or AiSensy, whichever is
 * selected; the AI then carries on the chat (Meta only: AiSensy has no public inbound API).
 */

export const CALL_OUTCOMES = ['whatsapp_yes', 'call_back', 'no_answer', 'not_interested', 'wrong_number'] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];
const CALL_NOTE = /^\[call:([a-z_]+)\]/;

const listQuery = z.object({
  country: z.string().regex(/^[A-Za-z]{2}$/).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const outcomeSchema = z.object({
  outcome: z.enum(CALL_OUTCOMES),
  note: z.string().max(2_000).optional(),
  /** Number confirmed on the call, in international format (+91…, +971…). */
  phone: z.string().max(30).optional(),
  contactName: z.string().max(120).optional(),
});

/** "+91 70171 76599" → "+917017176599"; null unless it is a plausible E.164 number. */
export function toE164(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^\d+]/g, '').replace(/^00/, '+');
  return /^\+[1-9]\d{7,14}$/.test(cleaned) ? cleaned : null;
}

@Injectable()
export class CallsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly audit: AuditLogService,
  ) {}

  private scope(user: AuthUser): Prisma.LeadWhereInput {
    return user.permissions.includes(PERMISSIONS.LEADS_READ_ALL) ? {} : { assignedToId: user.id };
  }

  private async setting<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
    const stored = await this.prisma.db.systemSetting.findUnique({ where: { key } });
    try {
      return stored ? parseSetting(key, stored.value) : (SETTINGS[key].default as SettingValue<K>);
    } catch {
      return SETTINGS[key].default as SettingValue<K>;
    }
  }

  /** Phone-only leads still worth a call: not contacted, not on WhatsApp yet, not suppressed. */
  async list(q: z.infer<typeof listQuery>, user: AuthUser) {
    const where: Prisma.LeadWhereInput = {
      ...this.scope(user),
      ...onDesk(user.desk),
      stage: { in: ['NEW', 'RESEARCHING', 'QUALIFIED', 'UNQUALIFIED', 'NURTURING'] },
      company: {
        phone: { not: null },
        ...(q.country ? (q.country.toUpperCase() === HOME_COUNTRY ? { OR: [{ country: null }, { country: { in: countrySpellings(HOME_COUNTRY) } }] } : { country: { in: countrySpellings(q.country) } }) : {}),
        contacts: { none: { email: { not: null }, emailStatus: { notIn: ['BOUNCED', 'INVALID'] } } },
      },
      conversations: { none: { channel: 'WHATSAPP' } },
    };
    const [total, leads] = await Promise.all([
      this.prisma.db.lead.count({ where }),
      this.prisma.db.lead.findMany({
        where,
        orderBy: [{ stage: 'asc' }, { totalScore: { sort: 'desc', nulls: 'last' } }, { createdAt: 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        select: {
          id: true, stage: true, temperature: true, totalScore: true, qualificationReason: true, createdAt: true,
          company: {
            select: {
              id: true, name: true, phone: true, website: true, industry: true, city: true, country: true, address: true,
              audits: { where: { status: 'SUCCEEDED' }, orderBy: { createdAt: 'desc' }, take: 1, select: { findings: { orderBy: { severity: 'desc' }, take: 3, select: { title: true } } } },
            },
          },
          matches: { where: { isPrimary: true }, take: 1, select: { offering: { select: { name: true } } } },
          notes: { orderBy: { createdAt: 'desc' }, take: 10, select: { body: true, createdAt: true, author: { select: { name: true } } } },
        },
      }),
    ]);
    const items = leads
      .map((l) => {
        const calls = l.notes.filter((n) => CALL_NOTE.test(n.body));
        const last = calls[0];
        const market = marketFor(l.company.country);
        return {
          id: l.id,
          stage: l.stage,
          temperature: l.temperature,
          totalScore: l.totalScore,
          company: { name: l.company.name, phone: l.company.phone, phoneE164: toE164(l.company.phone), website: l.company.website, industry: l.company.industry, city: l.company.city, country: l.company.country, address: l.company.address },
          market: market && market.code !== HOME_COUNTRY ? { code: market.code, flag: market.flag, name: market.name, timezone: market.timezone } : null,
          offering: l.matches[0]?.offering.name ?? null,
          briefing: [
            l.company.website ? null : 'No website found: a website or ordering app is the natural pitch.',
            ...(l.company.audits[0]?.findings ?? []).map((f) => `Website: ${f.title}`),
            l.qualificationReason,
          ].filter(Boolean) as string[],
          calls: { count: calls.length, last: last ? { outcome: CALL_NOTE.exec(last.body)![1], note: last.body.replace(CALL_NOTE, '').trim(), at: last.createdAt, by: last.author?.name ?? null } : null },
        };
      });
    // Not yet called first, then call-backs, then those that did not answer.
    const rank = (o?: string) => (!o ? 0 : o === 'call_back' ? 1 : 2);
    items.sort((a, b) => rank(a.calls.last?.outcome) - rank(b.calls.last?.outcome));
    return { total, page: q.page, pageSize: q.pageSize, items };
  }

  async recordOutcome(leadId: string, input: z.infer<typeof outcomeSchema>, user: AuthUser) {
    const lead = await this.prisma.db.lead.findFirst({ where: { id: leadId, ...this.scope(user) }, include: { company: true } });
    if (!lead) throw new NotFoundException('Lead not found');
    const phone = toE164(input.phone ?? lead.company.phone);
    const day = new Date().toISOString().slice(0, 10);
    const note = async (text: string) => this.prisma.db.note.create({ data: { leadId, authorId: user.id, body: `[call:${input.outcome}] ${text}${input.note ? ` — ${input.note}` : ''}`.slice(0, 10_000) } });
    let result: Record<string, unknown> = { outcome: input.outcome };

    switch (input.outcome) {
      case 'no_answer':
        await note('No answer.');
        break;
      case 'call_back':
        await note('Asked to call back.');
        break;
      case 'wrong_number':
        await note(`Wrong number (${lead.company.phone ?? 'none'}).`);
        await this.prisma.db.lead.update({ where: { id: leadId }, data: { stage: 'DISQUALIFIED', qualificationReason: 'Wrong phone number' } });
        break;
      case 'not_interested':
        await note('Not interested: do not contact.');
        if (phone) await suppressContact(this.prisma.db, { phoneE164: phone }, 'MANUAL', `not interested on a call (${user.email}, ${day})`);
        await this.prisma.db.lead.update({ where: { id: leadId }, data: { stage: 'LOST' } });
        break;
      case 'whatsapp_yes':
        result = { ...result, ...(await this.startWhatsApp(lead, phone, input, user, day)) };
        await note(`Agreed to continue on WhatsApp (${phone}).`);
        break;
    }
    await this.audit.record({ actorUserId: user.id, action: `lead.call_${input.outcome}`, entityType: 'Lead', entityId: leadId, metadata: { note: input.note ?? null } as Prisma.InputJsonValue });
    return result;
  }

  /** Records the consent given on the call and queues the approved opening template. */
  private async startWhatsApp(lead: { id: string; companyId: string }, phone: string | null, input: z.infer<typeof outcomeSchema>, user: AuthUser, day: string) {
    if (!phone) throw new ConflictException('Enter the WhatsApp number in international format, e.g. +91 98260 12345');
    const suppressed = await findSuppression(this.prisma.db, { phoneE164: phone });
    if (suppressed) throw new ConflictException(`This number is on the do-not-contact list (${suppressed.reason})`);

    const existing = await this.prisma.db.contact.findFirst({ where: { companyId: lead.companyId, phoneE164: phone } });
    const contact = existing
      ? await this.prisma.db.contact.update({ where: { id: existing.id }, data: { fullName: existing.fullName ?? input.contactName ?? null } })
      : await this.prisma.db.contact.create({ data: { companyId: lead.companyId, fullName: input.contactName ?? null, phone, phoneE164: phone, source: 'MANUAL' } });
    await this.prisma.db.contact.update({
      where: { id: contact.id },
      data: { consentStatus: 'GRANTED', consentSource: `Agreed to WhatsApp on a phone call, ${day} (recorded by ${user.email})`.slice(0, 200), consentAt: new Date() },
    });
    await this.prisma.db.lead.update({ where: { id: lead.id }, data: { primaryContactId: contact.id } });

    const policy = await this.setting('outreach.policy');
    const provider = (await this.setting('channels.whatsapp')).provider;
    if (!policy.whatsappTemplate) {
      return { contactId: contact.id, whatsappStarted: false, reason: 'Consent saved. Set the opening template (Settings → General → outreach.policy.whatsappTemplate) to send the first WhatsApp message.' };
    }
    const conversation = await this.prisma.db.conversation.create({ data: { leadId: lead.id, contactId: contact.id, channel: 'WHATSAPP', mode: 'AI' } });
    const message = await this.prisma.db.message.create({
      data: {
        conversationId: conversation.id,
        direction: 'OUTBOUND',
        authorType: 'HUMAN',
        body: `WhatsApp opening template "${policy.whatsappTemplate.name}" (agreed on a phone call)`,
        status: 'QUEUED',
        idempotencyKey: `call-wa-${randomUUID()}`,
        meta: { kind: 'human', authorUserId: user.id, source: 'call_list', provider },
      },
    });
    await this.queues.get(QUEUES.OUTREACH).add('send', { messageId: message.id }, { jobId: `send-${message.id}`, priority: JOB_PRIORITY.CONVERSATION });
    return {
      contactId: contact.id,
      conversationId: conversation.id,
      whatsappStarted: true,
      provider,
      note: provider === 'aisensy' ? 'Opening template sent through AiSensy. Replies arrive in AiSensy, not in this inbox (AiSensy has no public inbound API).' : 'Opening template sent. When they reply, the AI carries on the chat.',
    };
  }
}

@Controller('calls')
export class CallsController {
  constructor(private readonly calls: CallsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  list(@Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>, @CurrentUser() user: AuthUser) {
    return this.calls.list(q, user);
  }

  @Post(':leadId/outcome')
  @RequirePermissions(PERMISSIONS.LEADS_WRITE)
  outcome(@Param('leadId') leadId: string, @Body(new ZodPipe(outcomeSchema)) body: z.infer<typeof outcomeSchema>, @CurrentUser() user: AuthUser) {
    return this.calls.recordOutcome(leadId, body, user);
  }
}

@Module({ controllers: [CallsController], providers: [CallsService] })
export class CallsModule {}
