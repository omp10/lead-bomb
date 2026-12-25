import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import type { ApiEnv } from '@appzeto/shared';
import { AuthModule } from './auth/auth.module';
import { AuditLogModule } from './common/audit-log.service';
import { AuthGuard } from './common/auth.guard';
import { PrismaExceptionFilter } from './common/prisma-exception.filter';
import { EnvModule } from './config/env.module';
import { HealthModule } from './health/health.controller';
import { PrismaModule } from './infra/prisma.service';
import { RedisModule } from './infra/redis.service';
import { OfferingsModule } from './offerings/offerings.module';
import { CaptureModule } from './capture/capture.module';
import { SettingsModule } from './settings/settings.module';
import { UsersModule } from './users/users.module';
import { AiInfraModule } from './infra/ai.module';
import { KnowledgeModule } from './knowledge/knowledge.module';
import { UsageModule } from './usage/usage.module';
import { CampaignsModule } from './campaigns/campaigns.module';
import { LeadsModule } from './leads/leads.module';
import { CallsModule } from './calls/calls.module';
import { SalesAgentsModule } from './sales-agents/sales-agents.module';
import { DemosModule } from './demos/demos.module';
import { LearningModule } from './learning/learning.module';
import { EnquiriesModule } from './enquiries/enquiries.module';
import { AuditsModule } from './audits/audits.module';
import { ScoringModule } from './scoring/scoring.module';
import { ConversationsModule } from './conversations/conversations.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { WhatsAppModule } from './whatsapp/whatsapp.module';
import { MeetingsModule } from './meetings/meetings.module';
import { TeamModule } from './team/team.module';
import { DashboardModule } from './dashboard/dashboard.module';

@Module({})
export class AppModule {
  static forRoot(env: ApiEnv): DynamicModule {
    return {
      module: AppModule,
      imports: [
        EnvModule.forRoot(env),
        LoggerModule.forRoot({
          pinoHttp: {
            level: env.LOG_LEVEL,
            transport: env.NODE_ENV === 'development' ? { target: 'pino-pretty', options: { singleLine: true } } : undefined,
            // Two webhook addresses hold a secret: keep it out of the logs.
            serializers: { req: (r: { url?: string }) => ({ ...r, url: r.url?.replace(/(webhooks\/(?:wati|indiamart)\/)[^/?]+/, '$1[secret]') }) },
            redact: ['req.headers.authorization', 'req.headers.cookie', 'req.body.password', 'req.body.refreshToken'],
            autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false },
          },
        }),
        ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 120 }]),
        JwtModule.register({ global: true }),
        PrismaModule,
        RedisModule,
        AuditLogModule,
        HealthModule,
        AuthModule,
        UsersModule,
        SettingsModule,
        OfferingsModule,
        AiInfraModule,
        KnowledgeModule,
        UsageModule,
        CampaignsModule,
        LeadsModule,
        CallsModule,
        SalesAgentsModule,
        DemosModule,
        LearningModule,
        EnquiriesModule,
        CaptureModule,
        AuditsModule,
        ScoringModule,
        ConversationsModule,
        WebhooksModule,
        WhatsAppModule,
        MeetingsModule,
        DashboardModule,
        TeamModule,
      ],
      providers: [
        // Order matters: rate limit first, then authentication/permissions.
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: PrismaExceptionFilter },
      ],
    };
  }
}
