import { Body, ConflictException, Controller, Get, Injectable, Module, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { hash } from '@node-rs/argon2';
import { PERMISSIONS } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPipe } from '../common/zod';
import { PrismaService } from '../infra/prisma.service';

const password = z.string().min(12, 'Password must be at least 12 characters').max(256);

/** WhatsApp number for alerts, reports and commands; empty = none. */
const phone = z.string().regex(/^\+[1-9]\d{7,14}$/, 'Use the international format, e.g. +919826012345').nullable();

const createUserSchema = z.object({
  email: z.email().max(254),
  name: z.string().min(1).max(120),
  password,
  roleKey: z.string().min(1),
  timezone: z.string().default('Asia/Kolkata'),
  isSalesRep: z.boolean().default(false),
  phoneE164: phone.optional(),
});

const updateUserSchema = z
  .object({
    name: z.string().min(1).max(120),
    password,
    roleKey: z.string().min(1),
    timezone: z.string(),
    isSalesRep: z.boolean(),
    phoneE164: phone,
    isActive: z.boolean(),
  })
  .partial();

const publicUser = {
  id: true,
  email: true,
  name: true,
  timezone: true,
  isSalesRep: true,
  phoneE164: true,
  isActive: true,
  lastLoginAt: true,
  createdAt: true,
  role: { select: { key: true, name: true } },
} as const;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  list() {
    return this.prisma.db.user.findMany({ select: publicUser, orderBy: { createdAt: 'asc' } });
  }

  listRoles() {
    return this.prisma.db.role.findMany({
      select: { key: true, name: true, description: true, permissions: { select: { permission: { select: { key: true } } } } },
      orderBy: { name: 'asc' },
    });
  }

  /** Commands act as the number's owner, so one number belongs to one person. */
  private async assertPhoneFree(phoneE164: string | null | undefined, userId?: string) {
    if (phoneE164 && (await this.prisma.db.user.findFirst({ where: { phoneE164, ...(userId ? { id: { not: userId } } : {}) } }))) throw new ConflictException('Another user already has this WhatsApp number');
  }

  async create(input: z.infer<typeof createUserSchema>, actorId: string) {
    await this.assertPhoneFree(input.phoneE164);
    const email = input.email.toLowerCase();
    if (await this.prisma.db.user.findUnique({ where: { email } })) throw new ConflictException('Email already in use');
    const role = await this.prisma.db.role.findUnique({ where: { key: input.roleKey } });
    if (!role) throw new NotFoundException(`Role ${input.roleKey} not found`);
    const user = await this.prisma.db.user.create({
      data: {
        email,
        name: input.name,
        passwordHash: await hash(input.password),
        roleId: role.id,
        timezone: input.timezone,
        isSalesRep: input.isSalesRep,
        phoneE164: input.phoneE164 ?? null,
      },
      select: publicUser,
    });
    await this.audit.record({ actorUserId: actorId, action: 'user.create', entityType: 'User', entityId: user.id, metadata: { email, role: role.key } });
    return user;
  }

  async update(id: string, input: z.infer<typeof updateUserSchema>, actorId: string) {
    const { password: newPassword, roleKey, ...rest } = input;
    await this.assertPhoneFree(rest.phoneE164, id);
    const role = roleKey ? await this.prisma.db.role.findUnique({ where: { key: roleKey } }) : undefined;
    if (roleKey && !role) throw new NotFoundException(`Role ${roleKey} not found`);
    const user = await this.prisma.db.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id },
        data: {
          ...rest,
          ...(role ? { roleId: role.id } : {}),
          ...(newPassword ? { passwordHash: await hash(newPassword) } : {}),
        },
        select: publicUser,
      });
      // Deactivation, role change or password change ends existing sessions.
      if (newPassword || role || rest.isActive === false) {
        await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      return updated;
    });
    await this.audit.record({
      actorUserId: actorId,
      action: 'user.update',
      entityType: 'User',
      entityId: id,
      metadata: { fields: Object.keys(input).filter((k) => k !== 'password').concat(newPassword ? ['password'] : []) },
    });
    return user;
  }
}

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.USERS_READ)
  list() {
    return this.users.list();
  }

  @Get('roles')
  @RequirePermissions(PERMISSIONS.USERS_READ)
  roles() {
    return this.users.listRoles();
  }

  @Post()
  @RequirePermissions(PERMISSIONS.USERS_MANAGE)
  create(@Body(new ZodPipe(createUserSchema)) body: z.infer<typeof createUserSchema>, @CurrentUser() actor: AuthUser) {
    return this.users.create(body, actor.id);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.USERS_MANAGE)
  update(
    @Param('id') id: string,
    @Body(new ZodPipe(updateUserSchema)) body: z.infer<typeof updateUserSchema>,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.users.update(id, body, actor.id);
  }
}

@Module({ controllers: [UsersController], providers: [UsersService] })
export class UsersModule {}
