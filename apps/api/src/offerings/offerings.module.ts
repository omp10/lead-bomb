import { Body, ConflictException, Controller, Get, Injectable, Module, Param, Patch, Post, Query } from '@nestjs/common';
import type { Prisma } from '@appzeto/database';
import { PERMISSIONS } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPatchPipe, ZodPipe } from '../common/zod';
import { PrismaService } from '../infra/prisma.service';

const offeringSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/).max(80),
  kind: z.enum(['PRODUCT', 'SERVICE']),
  name: z.string().min(1).max(120),
  category: z.string().min(1).max(80),
  summary: z.string().min(1).max(1000),
  description: z.string().max(20_000).nullish(),
  features: z.array(z.string().max(300)).max(100).default([]),
  targetIndustries: z.array(z.string().max(100)).max(50).default([]),
  idealCustomerHints: z.array(z.string().max(300)).max(50).default([]),
  websiteUrl: z.url().nullish(),
  pricingGuidance: z.string().max(5000).nullish(),
  priceMinUsd: z.number().nonnegative().nullish(),
  priceMaxUsd: z.number().nonnegative().nullish(),
  isActive: z.boolean().default(true),
  verifiedOnWebsite: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
});
const updateOfferingSchema = offeringSchema.partial();
const listQuerySchema = z.object({
  kind: z.enum(['PRODUCT', 'SERVICE']).optional(),
  active: z.enum(['true', 'false']).optional(),
});

@Injectable()
export class OfferingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  list(q: z.infer<typeof listQuerySchema>) {
    return this.prisma.db.offering.findMany({
      where: { kind: q.kind, isActive: q.active === undefined ? undefined : q.active === 'true' },
      orderBy: [{ kind: 'asc' }, { sortOrder: 'asc' }],
      include: { caseStudies: { select: { id: true, title: true, isApproved: true } } },
    });
  }

  get(idOrSlug: string) {
    return this.prisma.db.offering.findFirstOrThrow({
      where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] },
      include: { caseStudies: true },
    });
  }

  async create(input: z.infer<typeof offeringSchema>, actorId: string) {
    if (await this.prisma.db.offering.findUnique({ where: { slug: input.slug } })) {
      throw new ConflictException('Slug already exists');
    }
    const offering = await this.prisma.db.offering.create({ data: input });
    await this.audit.record({ actorUserId: actorId, action: 'offering.create', entityType: 'Offering', entityId: offering.id });
    return offering;
  }

  async update(id: string, input: z.infer<typeof updateOfferingSchema>, actorId: string) {
    const offering = await this.prisma.db.offering.update({ where: { id }, data: input });
    await this.audit.record({
      actorUserId: actorId,
      action: 'offering.update',
      entityType: 'Offering',
      entityId: id,
      metadata: { fields: Object.keys(input) } as Prisma.InputJsonValue,
    });
    return offering;
  }
}

/** Product & service catalogue. The AI reads only from here and the knowledge base — nothing is hardcoded. */
@Controller('offerings')
export class OfferingsController {
  constructor(private readonly offerings: OfferingsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.OFFERINGS_READ)
  list(@Query(new ZodPipe(listQuerySchema)) q: z.infer<typeof listQuerySchema>) {
    return this.offerings.list(q);
  }

  @Get(':idOrSlug')
  @RequirePermissions(PERMISSIONS.OFFERINGS_READ)
  get(@Param('idOrSlug') idOrSlug: string) {
    return this.offerings.get(idOrSlug);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.OFFERINGS_MANAGE)
  create(@Body(new ZodPipe(offeringSchema)) body: z.infer<typeof offeringSchema>, @CurrentUser() actor: AuthUser) {
    return this.offerings.create(body, actor.id);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.OFFERINGS_MANAGE)
  update(
    @Param('id') id: string,
    @Body(new ZodPatchPipe(updateOfferingSchema)) body: z.infer<typeof updateOfferingSchema>,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.offerings.update(id, body, actor.id);
  }
}

@Module({ controllers: [OfferingsController], providers: [OfferingsService] })
export class OfferingsModule {}
