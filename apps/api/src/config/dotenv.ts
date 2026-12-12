import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';

/**
 * Minimal .env loader for local development. In Docker/production, variables come
 * from the environment and no file is read. Existing variables are never overwritten.
 */
export function loadRootDotenv(file: string): void {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    const [, key, raw] = m as unknown as [string, string, string];
    if (process.env[key] !== undefined) continue;
    process.env[key] = raw.replace(/^(['"])(.*)\1$/, '$2');
  }
}

/** Repository root (this file is apps/api/{src|dist}/config/dotenv.*). */
export const REPO_ROOT = path.resolve(__dirname, '../../../..');
