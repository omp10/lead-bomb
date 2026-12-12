import { Global, Injectable, Module } from '@nestjs/common';
import type { Prisma } from '@appzeto/database';
import { PrismaService } from '../infra/prisma.service';

export interface AuditEntry {
  actorUserId?: string | null;
  actorType?: 'USER' | 'AGENT' | 'SYSTEM';
  action: string;
  entityType?: string;
  entityId?: string;
  metadata?: Prisma.InputJsonValue;
  ip?: string;
}

/** Append-only audit trail for security-relevant and business-relevant actions. */
@Injectable()
export class AuditLogService {
  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry, tx?: Prisma.TransactionClient): Promise<void> {
    const db = tx ?? this.prisma.db;
    await db.auditLog.create({
      data: {
        actorType: entry.actorType ?? (entry.actorUserId ? 'USER' : 'SYSTEM'),
        actorUserId: entry.actorUserId ?? null,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        metadata: entry.metadata,
        ip: entry.ip,
      },
    });
  }
}

@Global()
@Module({ providers: [AuditLogService], exports: [AuditLogService] })
export class AuditLogModule {}
