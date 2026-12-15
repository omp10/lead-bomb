import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, Post, Put, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { notifyLeadOwners } from '@appzeto/database';
import { type ApiEnv, assertSafeUrl, DEMO_KIND_LABEL, isLinkPreviewBot, MAX_DEMO_FILE_BYTES, PERMISSIONS } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, Public, RequirePermissions } from '../common/auth.decorators';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPatchPipe, ZodPipe } from '../common/zod';
import { REPO_ROOT } from '../config/dotenv';
import { ENV } from '../config/env.module';
import { PrismaService } from '../infra/prisma.service';

/**
 * Demo library (store links, videos, brochures, portfolio) and the public tracked-link
 * redirect. Agents only choose among active assets; opening a link is a buying signal.
 */

const KINDS = ['PLAY_STORE', 'APP_STORE', 'VIDEO', 'WEB_DEMO', 'BROCHURE', 'PORTFOLIO', 'CASE_STUDY'] as const;

const FILE_KEY = /^[a-f0-9]{64}\.(pdf|mp4)$/;

/** Read from the bytes, never from the name or what the browser claims. */
export function demoFileType(b: Buffer): 'pdf' | 'mp4' | null {
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (b.subarray(4, 8).toString('latin1') === 'ftyp' && b.subarray(8, 10).toString('latin1') !== 'qt') return 'mp4';
  return null;
}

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
  /** May be empty when a file was uploaded */
  url: safeHttpsUrl.or(z.literal('')).default(''),
  fileKey: z.string().regex(FILE_KEY).nullish(),
  fileName: z.string().trim().max(200).nullish(),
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
  private readonly dir: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    @Inject(ENV) env: ApiEnv,
  ) {
    this.dir = path.resolve(REPO_ROOT, env.STORAGE_DIR, 'demos');
  }

  /** Only a checked hash name ever reaches the disk path. */
  private filePath(key: string | null) {
    if (!key || !FILE_KEY.test(key)) return null;
    const f = path.join(this.dir, key);
    return existsSync(f) ? f : null;
  }

  private check(a: { url?: string | null; fileKey?: string | null }) {
    if (!a.url && !a.fileKey) throw new BadRequestException('Add a link or upload a file');
    if (a.fileKey && !this.filePath(a.fileKey)) throw new BadRequestException('Upload the file again');
  }

  async saveFile(file: Express.Multer.File | undefined) {
    if (!file?.buffer.length) throw new BadRequestException('Choose a file');
    const type = demoFileType(file.buffer);
    if (!type) throw new BadRequestException('Use an MP4 video or a PDF');
    const fileKey = `${createHash('sha256').update(file.buffer).digest('hex')}.${type}`;
    await mkdir(this.dir, { recursive: true });
    await writeFile(path.join(this.dir, fileKey), file.buffer);
    const stem = path.parse(Buffer.from(file.originalname, 'latin1').toString('utf8')).name.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim().slice(0, 120) || 'demo';
    return { fileKey, fileName: `${stem}.${type}`, size: file.buffer.length };
  }

  async assetFile(id: string) {
    const a = await this.prisma.db.demoAsset.findUnique({ where: { id }, select: { fileKey: true } });
    return this.filePath(a?.fileKey ?? null);
  }

  /** The file behind a tracked link. WhatsApp's servers fetch it too, so it never counts as an open. */
  async linkFile(token: string) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
    const link = await this.prisma.db.demoLink.findUnique({ where: { token }, select: { asset: { select: { fileKey: true } } } });
    return this.filePath(link?.asset.fileKey ?? null);
  }

  async list(user: AuthUser) {
    const assets = await this.prisma.db.demoAsset.findMany({
      where: user.desk ? { desk: { in: ['ALL', user.desk === 'india' ? 'INDIA' : 'INTERNATIONAL'] } } : {},
      orderBy: [{ isActive: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
      include: { _count: { select: { links: true } } },
    });
    const opened = await this.prisma.db.demoLink.groupBy({ by: ['assetId'], where: { opens: { gt: 0 } }, _count: { _all: true } });
    const openedBy = new Map(opened.map((o) => [o.assetId, o._count._all]));
    return assets.map(({ _count, ...a }) => ({ ...a, sent: _count.links, opened: openedBy.get(a.id) ?? 0 }));
  }

  async create(input: z.infer<typeof assetSchema>, user: AuthUser) {
    this.check(input);
    const a = await this.prisma.db.demoAsset.create({ data: input });
    await this.audit.record({ actorUserId: user.id, action: 'demo.create', entityType: 'DemoAsset', entityId: a.id, metadata: { title: a.title } });
    return a;
  }

  async update(id: string, input: Partial<z.infer<typeof assetSchema>>, user: AuthUser) {
    const current = await this.prisma.db.demoAsset.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Demo not found');
    if ('url' in input || 'fileKey' in input) this.check({ ...current, ...input });
    const a = await this.prisma.db.demoAsset.update({ where: { id }, data: input });
    await this.audit.record({ actorUserId: user.id, action: 'demo.update', entityType: 'DemoAsset', entityId: id, metadata: { fields: Object.keys(input) } });
    return a;
  }

  async remove(id: string, user: AuthUser) {
    const a = await this.prisma.db.demoAsset.findUnique({ where: { id }, include: { _count: { select: { links: true } } } });
    if (!a) throw new NotFoundException('Demo not found');
    // Links already sent keep working: an asset that was shared is switched off, not deleted.
    if (a._count.links) await this.prisma.db.demoAsset.update({ where: { id }, data: { isActive: false } });
    else {
      await this.prisma.db.demoAsset.delete({ where: { id } });
      const file = this.filePath(a.fileKey);
      if (file && !(await this.prisma.db.demoAsset.count({ where: { fileKey: a.fileKey } }))) await rm(file, { force: true });
    }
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
    return link.asset.url || (this.filePath(link.asset.fileKey) ? `/api/v1/d/${token}/file` : null);
  }
}

/** Type comes from our own file name (pdf or mp4 only); the browser may not guess another one. */
function sendDemoFile(res: Response, file: string | null) {
  if (!file) {
    res.status(404).type('text/plain').send('This file is no longer available.');
    return;
  }
  res.removeHeader('Content-Security-Policy'); // the browser's PDF viewer needs it gone; the file cannot run scripts
  res.setHeader('X-Content-Type-Options', 'nosniff').setHeader('X-Robots-Tag', 'noindex').setHeader('Content-Disposition', 'inline');
  res.type(path.extname(file)).sendFile(file, { cacheControl: false });
}

@Controller()
export class DemosController {
  constructor(private readonly demos: DemosService) {}

  @Get('demos')
  @RequirePermissions(PERMISSIONS.OFFERINGS_READ)
  list(@CurrentUser() user: AuthUser) {
    return this.demos.list(user);
  }

  @Post('demos')
  @RequirePermissions(PERMISSIONS.OFFERINGS_MANAGE)
  create(@Body(new ZodPipe(assetSchema)) body: z.infer<typeof assetSchema>, @CurrentUser() user: AuthUser) {
    return this.demos.create(body, user);
  }

  @Put('demos/:id')
  @RequirePermissions(PERMISSIONS.OFFERINGS_MANAGE)
  update(@Param('id') id: string, @Body(new ZodPatchPipe(assetSchema.partial())) body: Partial<z.infer<typeof assetSchema>>, @CurrentUser() user: AuthUser) {
    return this.demos.update(id, body, user);
  }

  @Delete('demos/:id')
  @RequirePermissions(PERMISSIONS.OFFERINGS_MANAGE)
  remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.demos.remove(id, user);
  }

  @Post('demos/file')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.OFFERINGS_MANAGE)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DEMO_FILE_BYTES, files: 1 } }))
  upload(@UploadedFile() file: Express.Multer.File | undefined) {
    return this.demos.saveFile(file);
  }

  @Get('demos/:id/file')
  @RequirePermissions(PERMISSIONS.OFFERINGS_READ)
  async file(@Param('id') id: string, @Res() res: Response) {
    sendDemoFile(res, await this.demos.assetFile(id));
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('d/:token/file')
  async publicFile(@Param('token') token: string, @Res() res: Response) {
    sendDemoFile(res, await this.demos.linkFile(token));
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
