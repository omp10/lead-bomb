import { Body, Controller, Delete, Get, Injectable, Module, NotFoundException, Param, Post, Put, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { notifyLeadOwners } from '@appzeto/database';
import { assertSafeUrl, DEMO_KIND_LABEL, isLinkPreviewBot, PERMISSIONS } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, Public, RequirePermissions } from '../common/auth.decorators';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPipe } from '../common/zod';
import { PrismaService } from '../infra/prisma.service';

/**
 * Demo library (store links, videos, brochures, portfolio) and the public tracked-link
 * redirect. Agents only choose among active assets; opening a link is a buying signal.
 */

const KINDS = ['PLAY_STORE', 'APP_STORE', 'VIDEO', 'WEB_DEMO', 'BROCHURE', 'PORTFOLIO', 'CASE_STUDY'] as const;

const safeHttpsUrl = z
  .string()
  .trim()
  .max(1_000)
  .refine((u) => {
    try {
      return assertSafeUrl(u).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Use a public https:// link');

const assetSchema = z.object({
  kind: z.enum(KINDS),
  title: z.string().trim().min(2).max(120),
  description: z.string().trim().min(5).max(500),
  url: safeHttpsUrl,
  offeringSlugs: z.array(z.string().max(80)).max(20).default([]),
  desk: z.enum(['ALL', 'INDIA', 'INTERNATIONAL']).default('ALL'),
  clientName: z.string().trim().max(120).nullish(),
  industry: z.string().trim().max(120).nullish(),
  result: z.string().trim().max(300).nullish(),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
});

@Injectable()
export class DemosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  async list() {
    const assets = await this.prisma.db.demoAsset.findMany({
      orderBy: [{ isActive: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
      include: { _count: { select: { links: true } } },
    });
    const opened = await this.prisma.db.demoLink.groupBy({ by: ['assetId'], where: { opens: { gt: 0 } }, _count: { _all: true } });
    const openedBy = new Map(opened.map((o) => [o.assetId, o._count._all]));
    return assets.map(({ _count, ...a }) => ({ ...a, sent: _count.links, opened: openedBy.get(a.id) ?? 0 }));
  }

  async create(input: z.infer<typeof assetSchema>, user: AuthUser) {
    const a = await this.prisma.db.demoAsset.create({ data: input });
    await this.audit.record({ actorUserId: user.id, action: 'demo.create', entityType: 'DemoAsset', entityId: a.id, metadata: { title: a.title } });
    return a;
  }

  async update(id: string, input: Partial<z.infer<typeof assetSchema>>, user: AuthUser) {
    if (!(await this.prisma.db.demoAsset.findUnique({ where: { id } }))) throw new NotFoundException('Demo not found');
    const a = await this.prisma.db.demoAsset.update({ where: { id }, data: input });
    await this.audit.record({ actorUserId: user.id, action: 'demo.update', entityType: 'DemoAsset', entityId: id, metadata: { fields: Object.keys(input) } });
    return a;
  }

  async remove(id: string, user: AuthUser) {
    const a = await this.prisma.db.demoAsset.findUnique({ where: { id }, include: { _count: { select: { links: true } } } });
    if (!a) throw new NotFoundException('Demo not found');
    // Links already sent keep working: an asset that was shared is switched off, not deleted.
    if (a._count.links) await this.prisma.db.demoAsset.update({ where: { id }, data: { isActive: false } });
    else await this.prisma.db.demoAsset.delete({ where: { id } });
    await this.audit.record({ actorUserId: user.id, action: 'demo.delete', entityType: 'DemoAsset', entityId: id, metadata: { title: a.title, deactivated: a._count.links > 0 } });
    return { removed: true, deactivated: a._count.links > 0 };
  }

  /** Records a real open (not a link preview) and returns where to send the visitor. */
  async open(token: string, userAgent: string | undefined) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
    const link = await this.prisma.db.demoLink.findUnique({ where: { token }, include: { asset: true, lead: { select: { id: true, company: { select: { name: true } } } } } });
    if (!link) return null;
    if (!isLinkPreviewBot(userAgent)) {
      const now = new Date();
      await this.prisma.db.demoLink.update({ where: { id: link.id }, data: { opens: { increment: 1 }, lastOpenedAt: now, firstOpenedAt: link.firstOpenedAt ?? now } });
      const total = await this.prisma.db.demoLink.aggregate({ where: { leadId: link.leadId }, _sum: { opens: true } });
      const opens = total._sum.opens ?? 0;
      const what = `${DEMO_KIND_LABEL[link.asset.kind] ?? 'demo'} "${link.asset.title}"`;
      if (link.opens === 0 || opens === 2) {
        await notifyLeadOwners(this.prisma.db, link.leadId, {
          type: opens >= 2 ? 'lead.buying_signal' : 'lead.demo_opened',
          title: opens >= 2 ? `${link.lead.company.name} keeps looking at your demos` : `${link.lead.company.name} opened the ${what}`,
          body: opens >= 2 ? `Opened demos ${opens} times. A good moment to call.` : `They opened the ${what} we sent.`,
          link: link.conversationId ? `/inbox/${link.conversationId}` : `/leads/${link.leadId}`,
        });
      }
    }
    return link.asset.url;
  }
}

@Controller()
export class DemosController {
  constructor(private readonly demos: DemosService) {}

  @Get('demos')
  @RequirePermissions(PERMISSIONS.OFFERINGS_READ)
  list() {
    return this.demos.list();
  }

  @Post('demos')
  @RequirePermissions(PERMISSIONS.OFFERINGS_MANAGE)
  create(@Body(new ZodPipe(assetSchema)) body: z.infer<typeof assetSchema>, @CurrentUser() user: AuthUser) {
    return this.demos.create(body, user);
  }

  @Put('demos/:id')
  @RequirePermissions(PERMISSIONS.OFFERINGS_MANAGE)
  update(@Param('id') id: string, @Body(new ZodPipe(assetSchema.partial())) body: Partial<z.infer<typeof assetSchema>>, @CurrentUser() user: AuthUser) {
    return this.demos.update(id, body, user);
  }

  @Delete('demos/:id')
  @RequirePermissions(PERMISSIONS.OFFERINGS_MANAGE)
  remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.demos.remove(id, user);
  }

  /** Public tracked link: /api/v1/d/<token> → the demo itself. */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('d/:token')
  async redirect(@Param('token') token: string, @Req() req: Request, @Res() res: Response) {
    const url = await this.demos.open(token, req.headers['user-agent']);
    res.setHeader('Cache-Control', 'no-store').setHeader('Referrer-Policy', 'no-referrer').setHeader('X-Robots-Tag', 'noindex');
    if (!url) {
      res.status(404).type('html').send('<!doctype html><title>Link not found</title><p style="font-family:sans-serif">This link is no longer available.</p>');
      return;
    }
    res.redirect(302, url);
  }
}

@Module({ controllers: [DemosController], providers: [DemosService] })
export class DemosModule {}
