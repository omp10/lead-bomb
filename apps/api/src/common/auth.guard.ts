import { type CanActivate, type ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { ApiEnv, Permission } from '@appzeto/shared';
import { ENV } from '../config/env.module';
import { DESK_HEADER, deskFromHeader } from './desk';
import { type AuthUser, IS_PUBLIC, REQUIRED_PERMISSIONS } from './auth.decorators';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: string;
  perms: Permission[];
}

/**
 * Global guard: every route needs a valid access token unless marked @Public(),
 * and must hold every permission listed in @RequirePermissions().
 * Permissions travel in the short-lived (15 min) access token; changes to a role
 * take effect at the next refresh.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    @Inject(ENV) private readonly env: ApiEnv,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    if (!token) throw new UnauthorizedException('Missing access token');

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(token, { secret: this.env.JWT_ACCESS_SECRET });
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }

    const user: AuthUser = { id: payload.sub, email: payload.email, role: payload.role, permissions: payload.perms, desk: deskFromHeader(req.headers[DESK_HEADER]) };
    req.user = user;

    const required = this.reflector.getAllAndOverride<Permission[]>(REQUIRED_PERMISSIONS, targets) ?? [];
    const missing = required.filter((p) => !user.permissions.includes(p));
    if (missing.length) throw new ForbiddenException(`Missing permission: ${missing.join(', ')}`);
    return true;
  }
}
