import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { assignUnownedLeads, desksConfig, deskWhere, Prisma } from '@appzeto/database';
import { type ApiEnv, DEFAULT_MARKET_SWITCH, type Desk, LIVE_EVENTS_CHANNEL, MARKET_TIERS, MARKETS, marketCode, parseSetting, SETTINGS, type SettingKey, type SettingValue } from '@appzeto/shared';
import { AuditLogService } from '../common/audit-log.service';
import { ENV } from '../config/env.module';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';

const isSettingKey = (key: string): key is SettingKey => Object.hasOwn(SETTINGS, key);

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly audit: AuditLogService,
    @Inject(ENV) private readonly env: ApiEnv,
  ) {}

/** Every market with its switch, recommendation and today's activity, for Settings → Markets. */
  async marketsOverview() {
    const config = await this.get('markets.config');
    const since = new Date(new Date().setUTCHours(0, 0, 0, 0));
    const rows = await this.prisma.db.$queryRaw<{ country: string | null; total: number; today: number; firstEmailsToday: number }[]>(Prisma.sql`
      SELECT c."country" AS country,
             count(DISTINCT l."id")::int AS total,
             count(DISTINCT l."id") FILTER (WHERE l."createdAt" >= ${since})::int AS today,
             count(DISTINCT m."id")::int AS "firstEmailsToday"
      FROM "Lead" l
      JOIN "Company" c ON c."id" = l."companyId"
      LEFT JOIN "Conversation" cv ON cv."leadId" = l."id"
      LEFT JOIN "Message" m ON m."conversationId" = cv."id" AND m."sentAt" >= ${since} AND m."meta"->>'kind' = 'first_outreach'
      GROUP BY 1`);
    const stats = new Map<string, { total: number; today: number; firstEmailsToday: number }>();
    for (const r of rows) {
      const code = marketCode(r.country) ?? 'IN';
      const s = stats.get(code) ?? { total: 0, today: 0, firstEmailsToday: 0 };
      stats.set(code, { total: s.total + r.total, today: s.today + r.today, firstEmailsToday: s.firstEmailsToday + r.firstEmailsToday });
    }
    const markets = Object.values(MARKETS).map((m) => ({
      code: m.code, name: m.name, flag: m.flag, region: m.region, timezone: m.timezone, workDays: m.workDays, currency: m.currency,
      businessEmailOnly: m.businessEmailOnly, tier: m.tier, note: m.note,
      switch: config.markets[m.code] ?? DEFAULT_MARKET_SWITCH,
      stats: stats.get(m.code) ?? { total: 0, today: 0, firstEmailsToday: 0 },
    }));
    return { tiers: MARKET_TIERS, markets };
  }

  async autoSend(desk: Desk) {
    const db = this.prisma.db;
    const [policy, gmail, waiting, sentToday] = await Promise.all([
      this.get('outreach.policy'),
      db.integrationCredential.count({ where: { provider: 'GOOGLE_WORKSPACE', status: 'CONNECTED' } }),
      db.approval.count({ where: { type: 'FIRST_OUTREACH', status: 'PENDING', lead: deskWhere(desk) } }),
      db.message.count({ where: { sentAt: { gte: new Date(new Date().setUTCHours(0, 0, 0, 0)) }, meta: { path: ['kind'], equals: 'first_outreach' }, conversation: { lead: deskWhere(desk) } } }),
    ]);
    return { desk, on: policy.autoSendFirstEmails[desk], emailConnected: gmail > 0 || Boolean(this.env.MAILBOX_ADDRESS), waiting, sentToday, maxEmailsPerDay: policy.maxEmailsPerDay };
  }

  async setAutoSend(desk: Desk, body: unknown, userId: string) {
    const on = (body as { on?: unknown } | null)?.on;
    if (typeof on !== 'boolean') throw new BadRequestException('Send { "on": true } or { "on": false }');
    const policy = await this.get('outreach.policy');
    await this.set('outreach.policy', { ...policy, autoSendFirstEmails: { ...policy.autoSendFirstEmails, [desk]: on } }, userId);
    return this.autoSend(desk);
  }

  async desksOverview() {
    const db = this.prisma.db;
    const open: Prisma.LeadWhereInput = { stage: { notIn: ['LOST', 'DISQUALIFIED', 'CONVERTED'] } };
    const [config, users, india, international, unownedIndia, unownedInternational] = await Promise.all([
      desksConfig(db),
      db.user.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, isSalesRep: true, role: { select: { name: true } } } }),
      db.lead.count({ where: { ...open, ...deskWhere('india') } }),
      db.lead.count({ where: { ...open, ...deskWhere('international') } }),
      db.lead.count({ where: { ...open, ...deskWhere('india'), assignedToId: null } }),
      db.lead.count({ where: { ...open, ...deskWhere('international'), assignedToId: null } }),
    ]);
    return { config, users, desks: { india: { open: india, unowned: unownedIndia }, international: { open: international, unowned: unownedInternational } } };
  }

  async assignLeads(userId: string) {
    const result = await assignUnownedLeads(this.prisma.db);
    await this.audit.record({ actorUserId: userId, action: 'desks.assign', entityType: 'Lead', metadata: result });
    return result;
  }

  /** Written by infrastructure/scripts/backup.sh and backup-verify.sh. */
  async backupStatus() {
    const rows = await this.prisma.db.systemSetting.findMany({ where: { key: { in: ['backup.status', 'backup.verify'] } } });
    const by = new Map(rows.map((r) => [r.key, r.value]));
    return { backup: by.get('backup.status') ?? null, verify: by.get('backup.verify') ?? null };
  }

  async getAll(): Promise<Record<string, unknown>> {
    const rows = await this.prisma.db.systemSetting.findMany();
    const stored = new Map(rows.map((r) => [r.key, r.value]));
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(SETTINGS) as SettingKey[]) {
      out[key] = stored.has(key) ? parseSetting(key, stored.get(key)) : SETTINGS[key].default;
    }
    return out;
  }

  async get<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
    const row = await this.prisma.db.systemSetting.findUnique({ where: { key } });
    return row ? parseSetting(key, row.value) : (SETTINGS[key].default as SettingValue<K>);
  }

  async set(key: string, value: unknown, userId: string): Promise<unknown> {
    if (!isSettingKey(key)) throw new BadRequestException(`Unknown setting: ${key}`);
    let parsed: unknown;
    try {
      parsed = parseSetting(key, value);
    } catch (err) {
      throw new BadRequestException({ message: `Invalid value for ${key}`, detail: (err as Error).message });
    }
    const previous = await this.get(key);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.systemSetting.upsert({
        where: { key },
        update: { value: parsed as Prisma.InputJsonValue, updatedById: userId },
        create: { key, value: parsed as Prisma.InputJsonValue, updatedById: userId },
      });
      await this.audit.record(
        {
          actorUserId: userId,
          action: 'settings.update',
          entityType: 'SystemSetting',
          entityId: key,
          metadata: { previous, next: parsed } as Prisma.InputJsonValue,
        },
        tx,
      );
    });
    await this.redis.client.publish(LIVE_EVENTS_CHANNEL, JSON.stringify({ type: 'settings.updated', key }));
    return parsed;
  }
}
