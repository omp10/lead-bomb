import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Desk, Permission } from '@appzeto/shared';

export const IS_PUBLIC = 'isPublic';
export const REQUIRED_PERMISSIONS = 'requiredPermissions';

/** Skip authentication (health, login, provider webhooks with their own verification). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Require every listed permission. */
export const RequirePermissions = (...permissions: Permission[]) => SetMetadata(REQUIRED_PERMISSIONS, permissions);

export interface AuthUser {
  id: string;
  email: string;
  role: string;
  permissions: Permission[];
  /** The side of the panel this request comes from; lists show only that side. */
  desk?: Desk;
}

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest().user;
});
