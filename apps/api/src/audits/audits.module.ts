import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import type { Prisma } from '@appzeto/database';
import { type ApiEnv, JOB_PRIORITY, PERMISSIONS, QUEUES } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPipe } from '../common/zod';
import { REPO_ROOT } from '../config/dotenv';
import { ENV } from '../config/env.module';
import { QueueService } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';

const listSchema = z.object({ companyId: z.string().optional(), leadId: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(20) });
const runSchema = z.object({ force: z.boolean().default(false) });

/** Strict policy for serving stored reports from the API origin: no scripts, no external loads. */
const REPORT_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

@Injectable()
export class AuditsService {
  private readonly storageDir: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly audit: AuditLogService,
    @Inject(ENV) env: ApiEnv,
  ) {
    this.storageDir = path.resolve(REPO_ROOT, env.STORAGE_DIR);
  }

  /** Users without leads:read_all may only see audits of companies with a lead assigned to them. */
  private companyScope(user: AuthUser): Prisma.WebsiteAuditWhereInput {
    return user.permissions.includes(PERMISSIONS.LEADS_READ_ALL) ? {} : { company: { leads: { some: { assignedToId: user.id } } } };
  }

  async list(q: z.infer<typeof listSchema>, user: AuthUser) {
    let companyId = q.companyId;
    if (q.leadId) companyId = (await this.prisma.db.lead.findUniqueOrThrow({ where: { id: q.leadId }, select: { companyId: true } })).companyId;
    return this.prisma.db.websiteAudit.findMany({
      where: { ...this.companyScope(user), ...(companyId ? { companyId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: q.limit,
      select: {
        id: true, url: true, status: true, scores: true, summary: true, error: true, createdAt: true, completedAt: true, cacheUntil: true,
        company: { select: { id: true, name: true, domain: true } },
        _count: { select: { findings: true } },
      },
    });
  }

  async get(id: string, user: AuthUser) {
    const a = await this.prisma.db.websiteAudit.findFirst({
      where: { id, ...this.companyScope(user) },
      include: {
        company: { select: { id: true, name: true, domain: true, website: true } },
        findings: { include: { offering: { select: { id: true, name: true, slug: true } } } },
      },
    });
    if (!a) throw new NotFoundException('Audit not found');
    const order = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
    a.findings.sort((x, y) => order.indexOf(x.severity) - order.indexOf(y.severity) || (x.basis === 'CONFIRMED' ? -1 : 1));
    const screenshots = ((a.screenshots ?? []) as { device: string }[]).map((s) => ({ device: s.device, url: `/api/v1/audits/${a.id}/screenshots/${s.device}` }));
    return {
      ...a,
      screenshots,
      reportUrl: a.reportPath ? `/api/v1/audits/${a.id}/report` : null,
      reportPdfUrl: a.reportPath && existsSync(this.file(a.id, 'report.pdf')) ? `/api/v1/audits/${a.id}/report.pdf` : null,
    };
  }

  async request(leadId: string, force: boolean, user: AuthUser) {
    const scope = user.permissions.includes(PERMISSIONS.LEADS_READ_ALL) ? {} : { assignedToId: user.id };
    const lead = await this.prisma.db.lead.findFirst({ where: { id: leadId, ...scope }, include: { company: { select: { id: true, website: true } } } });
    if (!lead) throw new NotFoundException('Lead not found');
    if (!lead.company.website) throw new NotFoundException('This company has no website to audit');
    const job = await this.queues.get(QUEUES.AUDIT).add(
      'audit',
      { companyId: lead.companyId, leadId: lead.id, campaignId: lead.campaignId ?? undefined, force },
      { jobId: `audit-${lead.companyId}-manual-${Date.now()}`, priority: JOB_PRIORITY.AUDIT },
    );
    await this.audit.record({ actorUserId: user.id, action: 'audit.request', entityType: 'Lead', entityId: leadId, metadata: { force } });
    return { queued: true, jobId: job.id, note: force ? 'A fresh audit will run.' : 'A recent audit (within the cache period) is reused if one exists.' };
  }

  /** Path of a stored artefact. Only fixed names are allowed: no user input reaches the path. */
  private file(auditId: string, name: 'report.html' | 'report.pdf' | 'desktop.jpg' | 'mobile.jpg') {
    if (!/^[a-z0-9]+$/i.test(auditId)) throw new NotFoundException();
    return path.join(this.storageDir, 'audits', auditId, name);
  }

  async artefact(id: string, name: 'report.html' | 'report.pdf' | 'desktop.jpg' | 'mobile.jpg', user: AuthUser) {
    const a = await this.prisma.db.websiteAudit.findFirst({ where: { id, ...this.companyScope(user) }, select: { id: true } });
    if (!a) throw new NotFoundException('Audit not found');
    const file = this.file(a.id, name);
    if (!existsSync(file)) throw new NotFoundException('File not available');
    return file;
  }
}

@Controller()
export class AuditsController {
  constructor(private readonly audits: AuditsService) {}

  @Get('audits')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  list(@Query(new ZodPipe(listSchema)) q: z.infer<typeof listSchema>, @CurrentUser() user: AuthUser) {
    return this.audits.list(q, user);
  }

  @Get('audits/:id')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  get(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.audits.get(id, user);
  }

  @Post('leads/:id/audit')
  @HttpCode(202)
  @RequirePermissions(PERMISSIONS.LEADS_WRITE)
  run(@Param('id') id: string, @Body(new ZodPipe(runSchema)) body: z.infer<typeof runSchema>, @CurrentUser() user: AuthUser) {
    return this.audits.request(id, body.force, user);
  }

  @Get('audits/:id/report')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  async report(@Param('id') id: string, @CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    const file = await this.audits.artefact(id, 'report.html', user);
    res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': REPORT_CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
    return new StreamableFile(createReadStream(file));
  }

  @Get('audits/:id/report.pdf')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  async pdf(@Param('id') id: string, @CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    const file = await this.audits.artefact(id, 'report.pdf', user);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="website-review-${id}.pdf"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(createReadStream(file));
  }

  @Get('audits/:id/screenshots/:device')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  async screenshot(@Param('id') id: string, @Param('device') device: string, @CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    if (device !== 'desktop' && device !== 'mobile') throw new NotFoundException();
    const file = await this.audits.artefact(id, `${device}.jpg`, user);
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
    return new StreamableFile(createReadStream(file));
  }
}

@Module({ controllers: [AuditsController], providers: [AuditsService] })
export class AuditsModule {}
