import { Controller, Get, Module, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../common/auth.decorators';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';

@Public()
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /** Liveness: the process is up. */
  @Get()
  live() {
    return { status: 'ok', uptimeSeconds: Math.round(process.uptime()) };
  }

  /** Readiness: dependencies reachable. Used by Docker health checks and Nginx. */
  @Get('ready')
  async ready() {
    const checks = await Promise.allSettled([
      this.prisma.db.$queryRaw`SELECT 1`,
      this.redis.client.ping(),
    ]);
    const result = {
      database: checks[0].status === 'fulfilled' ? 'ok' : 'down',
      redis: checks[1].status === 'fulfilled' ? 'ok' : 'down',
    };
    if (Object.values(result).some((v) => v !== 'ok')) throw new ServiceUnavailableException(result);
    return { status: 'ok', ...result };
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
