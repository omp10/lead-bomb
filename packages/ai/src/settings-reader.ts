import type { PrismaClient } from '@appzeto/database';
import { parseSetting, SETTINGS, type SettingKey, type SettingValue } from '@appzeto/shared';

/**
 * Reads runtime settings with a short cache. Admin changes apply within `ttlMs`
 * without restarting the API or worker.
 */
export class SettingsReader {
  private cache = new Map<SettingKey, { value: unknown; at: number }>();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly ttlMs = 10_000,
  ) {}

  async get<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.value as SettingValue<K>;
    const row = await this.prisma.systemSetting.findUnique({ where: { key } });
    const value = row ? parseSetting(key, row.value) : (SETTINGS[key].default as SettingValue<K>);
    this.cache.set(key, { value, at: Date.now() });
    return value;
  }

  invalidate(key?: SettingKey) {
    if (key) this.cache.delete(key);
    else this.cache.clear();
  }
}
