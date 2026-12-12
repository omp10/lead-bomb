import { Global, Inject, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { createPrismaClient, type PrismaClient } from '@appzeto/database';
import type { ApiEnv } from '@appzeto/shared';
import { ENV } from '../config/env.module';

/** Holds the single PrismaClient for the API process. Inject it and use `.db`. */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly db: PrismaClient;

  constructor(@Inject(ENV) env: ApiEnv) {
    this.db = createPrismaClient({ databaseUrl: env.DATABASE_URL, maxConnections: 10 });
  }

  async onModuleDestroy() {
    await this.db.$disconnect();
  }
}

@Global()
@Module({ providers: [PrismaService], exports: [PrismaService] })
export class PrismaModule {}
