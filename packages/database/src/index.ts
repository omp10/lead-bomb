import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client';

export * from './generated/prisma/client';
export * from './crm';

export interface CreatePrismaOptions {
  databaseUrl: string;
  /** Max pool connections for this process (keep low on a small VPS). */
  maxConnections?: number;
}

export function createPrismaClient({ databaseUrl, maxConnections = 10 }: CreatePrismaOptions): PrismaClient {
  const adapter = new PrismaPg({ connectionString: databaseUrl, max: maxConnections });
  return new PrismaClient({ adapter });
}
export * from './scoring-store';
export * from './messaging';
export * from './sales-agents';
export * from './enquiries';
export * from './desks';
export * from './ab-tests';
export * from './team';
export * from './whatsapp';
