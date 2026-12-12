import 'reflect-metadata';
import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { describe, expect, it } from 'vitest';
import type { ApiEnv } from '@appzeto/shared';
import { IS_PUBLIC, REQUIRED_PERMISSIONS } from './auth.decorators';
import { AuthGuard } from './auth.guard';

const env = { JWT_ACCESS_SECRET: 'x'.repeat(40) } as ApiEnv;
const jwt = new JwtService();

function ctx(headers: Record<string, string>, meta: Record<string, unknown> = {}) {
  const handler = () => undefined;
  for (const [k, v] of Object.entries(meta)) Reflect.defineMetadata(k, v, handler);
  const req: Record<string, unknown> = { headers };
  return {
    req,
    context: {
      getHandler: () => handler,
      getClass: () => class {},
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext,
  };
}

const token = (perms: string[], secret = env.JWT_ACCESS_SECRET, expiresIn = 60) =>
  jwt.signAsync({ sub: 'u1', email: 'a@b.c', role: 'admin', perms }, { secret, expiresIn });

describe('AuthGuard', () => {
  const guard = new AuthGuard(new Reflector(), jwt, env);

  it('allows @Public routes without a token', async () => {
    const { context } = ctx({}, { [IS_PUBLIC]: true });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('rejects a missing token', async () => {
    await expect(guard.canActivate(ctx({}).context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token signed with another secret', async () => {
    const t = await token([], 'y'.repeat(40));
    await expect(guard.canActivate(ctx({ authorization: `Bearer ${t}` }).context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('attaches the user for a valid token', async () => {
    const t = await token(['leads:read']);
    const { context, req } = ctx({ authorization: `Bearer ${t}` });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.user).toMatchObject({ id: 'u1', permissions: ['leads:read'] });
  });

  it('enforces required permissions', async () => {
    const t = await token(['leads:read']);
    const { context } = ctx({ authorization: `Bearer ${t}` }, { [REQUIRED_PERMISSIONS]: ['settings:manage'] });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
  });
});
