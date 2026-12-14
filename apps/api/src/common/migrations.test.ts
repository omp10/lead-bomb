import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = join(__dirname, '..', '..', '..', '..', 'packages', 'database', 'prisma', 'migrations');

describe('migration files', () => {
  it('contain only SQL (no tool output pasted in)', () => {
    for (const name of readdirSync(dir).filter((n) => /^\d{14}_/.test(n))) {
      const sql = readFileSync(join(dir, name, 'migration.sql'), 'utf8');
      const first = sql.split('\n').find((l) => l.trim()) ?? '';
      expect(first, name).toMatch(/^(--|CREATE|ALTER|DROP|INSERT|UPDATE|BEGIN)/);
      expect(sql, name).not.toMatch(/injected env|Loaded Prisma config|◇/);
    }
  });
});
