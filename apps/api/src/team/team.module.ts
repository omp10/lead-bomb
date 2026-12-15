import { randomBytes } from 'node:crypto';
import { Body, ConflictException, Controller, Delete, Get, Headers, HttpCode, Inject, Injectable, Module, NotFoundException, Param, Post, Res, UnauthorizedException } from '@nestjs/common';
import { teamMember } from '@appzeto/database';
import { type ApiEnv, eventSigningSecret, parseSetting, PERMISSIONS, safePostJson, SETTINGS, type SettingKey, type SettingValue, sha256, signEvent } from '@appzeto/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditLogService } from '../common/audit-log.service';
import { type AuthUser, CurrentUser, Public, RequirePermissions } from '../common/auth.decorators';
import { ZodPipe } from '../common/zod';
import { ENV } from '../config/env.module';
import { PrismaService } from '../infra/prisma.service';
import { handleMcp } from './mcp';

const keySchema = z.object({ name: z.string().trim().min(1).max(60) });
const MAX_KEYS = 5;

@Injectable()
export class TeamService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    @Inject(ENV) private readonly env: ApiEnv,
  ) {}

  private async setting<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
    const row = await this.prisma.db.systemSetting.findUnique({ where: { key } });
    try {
      return row ? parseSetting(key, row.value) : (SETTINGS[key].default as SettingValue<K>);
    } catch {
      return SETTINGS[key].default as SettingValue<K>;
    }
  }

  /* ───────────── Keys for Claude ───────────── */

  async keys(user: AuthUser) {
    const keys = await this.prisma.db.accessKey.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' }, select: { id: true, name: true, createdAt: true, lastUsedAt: true } });
    return { url: `${this.env.API_PUBLIC_URL.replace(/\/+$/, '')}/api/v1/mcp`, keys };
  }

  /** The key is shown once; only its hash is stored. */
  async createKey(name: string, user: AuthUser) {
    if ((await this.prisma.db.accessKey.count({ where: { userId: user.id } })) >= MAX_KEYS) throw new ConflictException(`At most ${MAX_KEYS} keys per person. Remove one first.`);
    const key = `sek_${randomBytes(32).toString('base64url')}`;
    const row = await this.prisma.db.accessKey.create({ data: { userId: user.id, name, keyHash: sha256(key) }, select: { id: true, name: true } });
    await this.audit.record({ actorUserId: user.id, action: 'access_key.create', entityType: 'AccessKey', entityId: row.id, metadata: { name } });
    return { ...row, key };
  }

  async removeKey(id: string, user: AuthUser) {
    const r = await this.prisma.db.accessKey.deleteMany({ where: { id, userId: user.id } });
    if (!r.count) throw new NotFoundException('Key not found');
    await this.audit.record({ actorUserId: user.id, action: 'access_key.remove', entityType: 'AccessKey', entityId: id });
    return { removed: true };
  }

  async mcp(header: string | undefined, body: unknown) {
    const key = /^Bearer (sek_[\w-]{43})$/.exec(header ?? '')?.[1];
    const row = key ? await this.prisma.db.accessKey.findUnique({ where: { keyHash: sha256(key) }, select: { id: true, userId: true } }) : null;
    // Permissions are read on every call, so a changed role or deactivated user takes effect at once.
    const me = row ? await teamMember(this.prisma.db, { id: row.userId }) : null;
    if (!row || !me) throw new UnauthorizedException('Invalid access key');
    await this.prisma.db.accessKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
    return handleMcp(this.prisma.db, me, (await this.setting('company.profile')).name, body);
  }

  /* ───────────── Events for n8n ───────────── */

  async events() {
    const [config, counts, lastSent, lastError] = await Promise.all([
      this.setting('events.config'),
      this.prisma.db.engineEvent.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.db.engineEvent.findFirst({ where: { status: 'SENT' }, orderBy: { sentAt: 'desc' }, select: { type: true, sentAt: true } }),
      this.prisma.db.engineEvent.findFirst({ where: { status: { not: 'SENT' }, lastError: { not: null } }, orderBy: { createdAt: 'desc' }, select: { lastError: true, createdAt: true } }),
    ]);
    const n = Object.fromEntries(counts.map((c) => [c.status, c._count._all]));
    return { config, waiting: n.PENDING ?? 0, sent: n.SENT ?? 0, failed: n.FAILED ?? 0, lastSent, lastError, signingSecret: eventSigningSecret(this.env.ENCRYPTION_KEY) };
  }

  async testEvent() {
    const { url } = await this.setting('events.config');
    if (!url) throw new ConflictException('Save an address first');
    const body = JSON.stringify({ id: `test-${Date.now()}`, type: 'test', occurredAt: new Date().toISOString(), company: { name: 'Test company' } });
    const ts = String(Math.floor(Date.now() / 1000));
    try {
      const status = await safePostJson(url, body, { 'x-engine-event': 'test', 'x-engine-timestamp': ts, 'x-engine-signature': signEvent(eventSigningSecret(this.env.ENCRYPTION_KEY), ts, body) });
      return { ok: status >= 200 && status < 300, message: `The address answered ${status}` };
    } catch (err) {
      return { ok: false, message: (err as Error).message.slice(0, 200) };
    }
  }
}

@Controller()
export class TeamController {
  constructor(private readonly team: TeamService) {}

  @Get('access-keys')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  keys(@CurrentUser() user: AuthUser) {
    return this.team.keys(user);
  }

  @Post('access-keys')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  create(@Body(new ZodPipe(keySchema)) body: z.infer<typeof keySchema>, @CurrentUser() user: AuthUser) {
    return this.team.createKey(body.name, user);
  }

  @Delete('access-keys/:id')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.team.removeKey(id, user);
  }

  @Get('engine-events')
  @RequirePermissions(PERMISSIONS.INTEGRATIONS_MANAGE)
  events() {
    return this.team.events();
  }

  @Post('engine-events/test')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.INTEGRATIONS_MANAGE)
  test() {
    return this.team.testEvent();
  }

  /** Model Context Protocol endpoint. Reached with an access key, not a panel session. */
  @Public()
  @Post('mcp')
  async mcp(@Headers('authorization') auth: string | undefined, @Body() body: unknown, @Res() res: Response) {
    const out = await this.team.mcp(auth, body);
    if (out) res.status(200).json(out);
    else res.status(202).end();
  }
}

@Module({ controllers: [TeamController], providers: [TeamService] })
export class TeamModule {}
