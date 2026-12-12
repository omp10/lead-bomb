import { randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { hash, verify } from '@node-rs/argon2';
import { type ApiEnv, type Permission, sha256 } from '@appzeto/shared';
import { ENV } from '../config/env.module';
import { PrismaService } from '../infra/prisma.service';
import { AuditLogService } from '../common/audit-log.service';
import type { AccessTokenPayload } from '../common/auth.guard';

export interface TokenPair {
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
}

// Verified against when the email is unknown, so response time does not reveal which emails exist.
let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= hash('timing-equaliser-not-a-real-password'));

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditLogService,
    @Inject(ENV) private readonly env: ApiEnv,
  ) {}

  async login(email: string, password: string, meta: RequestMeta): Promise<TokenPair> {
    const user = await this.prisma.db.user.findUnique({
      where: { email: email.trim().toLowerCase() },
      include: { role: { include: { permissions: { include: { permission: true } } } } },
    });

    const ok = user ? await verify(user.passwordHash, password) : (await verify(await getDummyHash(), password), false);
    if (!user || !ok || !user.isActive) {
      await this.audit.record({ action: 'auth.login_failed', metadata: { email: email.toLowerCase() }, ip: meta.ip });
      throw new UnauthorizedException('Invalid email or password');
    }

    await this.prisma.db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await this.audit.record({ actorUserId: user.id, action: 'auth.login', ip: meta.ip });

    const perms = user.role.permissions.map((rp) => rp.permission.key as Permission);
    return this.issueTokens({ sub: user.id, email: user.email, role: user.role.key, perms }, randomUUID(), meta);
  }

  /**
   * Rotates a refresh token. Presenting an already-rotated token means it was stolen
   * or replayed, so the whole token family (that login session) is revoked.
   */
  async refresh(refreshToken: string, meta: RequestMeta): Promise<TokenPair> {
    const stored = await this.prisma.db.refreshToken.findUnique({ where: { tokenHash: sha256(refreshToken) } });
    if (!stored) throw new UnauthorizedException('Invalid refresh token');

    if (stored.revokedAt) {
      await this.prisma.db.refreshToken.updateMany({
        where: { familyId: stored.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.record({
        actorUserId: stored.userId,
        action: 'auth.refresh_token_reuse',
        metadata: { familyId: stored.familyId },
        ip: meta.ip,
      });
      throw new UnauthorizedException('Refresh token reuse detected; please sign in again');
    }
    if (stored.expiresAt < new Date()) throw new UnauthorizedException('Refresh token expired');

    const user = await this.prisma.db.user.findUnique({
      where: { id: stored.userId },
      include: { role: { include: { permissions: { include: { permission: true } } } } },
    });
    if (!user || !user.isActive) throw new UnauthorizedException('Account disabled');

    const perms = user.role.permissions.map((rp) => rp.permission.key as Permission);
    const pair = await this.issueTokens(
      { sub: user.id, email: user.email, role: user.role.key, perms },
      stored.familyId,
      meta,
    );
    await this.prisma.db.refreshToken.update({
      where: { id: stored.id },
      data: { revokedAt: new Date(), replacedBy: sha256(pair.refreshToken) },
    });
    return pair;
  }

  async logout(refreshToken: string, userId: string): Promise<void> {
    const stored = await this.prisma.db.refreshToken.findUnique({ where: { tokenHash: sha256(refreshToken) } });
    if (stored && stored.userId === userId) {
      await this.prisma.db.refreshToken.updateMany({
        where: { familyId: stored.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    await this.audit.record({ actorUserId: userId, action: 'auth.logout' });
  }

  async me(userId: string) {
    const user = await this.prisma.db.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        timezone: true,
        isSalesRep: true,
        role: { select: { key: true, name: true, permissions: { select: { permission: { select: { key: true } } } } } },
      },
    });
    return {
      ...user,
      role: { key: user.role.key, name: user.role.name },
      permissions: user.role.permissions.map((p) => p.permission.key),
    };
  }

  private async issueTokens(payload: AccessTokenPayload, familyId: string, meta: RequestMeta): Promise<TokenPair> {
    const accessToken = await this.jwt.signAsync(payload, {
      secret: this.env.JWT_ACCESS_SECRET,
      expiresIn: this.env.JWT_ACCESS_TTL_SECONDS,
    });
    const refreshToken = randomBytes(48).toString('base64url');
    const expiresAt = new Date(Date.now() + this.env.JWT_REFRESH_TTL_DAYS * 24 * 3600 * 1000);
    await this.prisma.db.refreshToken.create({
      data: {
        userId: payload.sub,
        tokenHash: sha256(refreshToken),
        familyId,
        expiresAt,
        ip: meta.ip,
        userAgent: meta.userAgent?.slice(0, 300),
      },
    });
    return {
      accessToken,
      accessTokenExpiresIn: this.env.JWT_ACCESS_TTL_SECONDS,
      refreshToken,
      refreshTokenExpiresAt: expiresAt.toISOString(),
    };
  }
}
