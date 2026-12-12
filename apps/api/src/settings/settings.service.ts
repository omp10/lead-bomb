import { BadRequestException, Injectable } from '@nestjs/common';
import type { Prisma } from '@appzeto/database';
import { LIVE_EVENTS_CHANNEL, parseSetting, SETTINGS, type SettingKey, type SettingValue } from '@appzeto/shared';
import { AuditLogService } from '../common/audit-log.service';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';

const isSettingKey = (key: string): key is SettingKey => Object.hasOwn(SETTINGS, key);

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly audit: AuditLogService,
  ) {}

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
