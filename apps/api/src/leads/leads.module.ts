import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  Module,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { parse as parseCsv } from 'csv-parse/sync';
import { type Prisma, upsertCompanyAndLead, upsertContact } from '@appzeto/database';
import { assertSafeUrl, JOB_PRIORITY, PERMISSIONS, QUEUES } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPipe } from '../common/zod';
import { QueueService } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';

const STAGES = ['NEW', 'RESEARCHING', 'QUALIFIED', 'UNQUALIFIED', 'CONTACTED', 'ENGAGED', 'NURTURING', 'MEETING_BOOKED', 'CONVERTED', 'LOST', 'DISQUALIFIED'] as const;
const TEMPS = ['UNSCORED', 'HOT', 'WARM', 'NORMAL', 'COLD'] as const;

const listSchema = z.object({
  campaignId: z.string().optional(),
  stage: z.enum(STAGES).optional(),
  temperature: z.enum(TEMPS).optional(),
  assignedToId: z.string().optional(),
  q: z.string().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  sort: z.enum(['newest', 'score']).default('newest'),
});

const website = z
  .string()
  .max(300)
  .transform((v) => (/^https?:\/\//i.test(v) ? v : `https://${v}`))
  .refine((v) => {
    try {
      assertSafeUrl(v);
      return true;
    } catch {
      return false;
    }
  }, 'Website must be a public http(s) address');

const manualSchema = z.object({
  companyName: z.string().min(1).max(200),
  website: website.nullish(),
  industry: z.string().max(100).nullish(),
  country: z.string().max(60).nullish(),
  city: z.string().max(60).nullish(),
  phone: z.string().max(40).nullish(),
  campaignId: z.string().nullish(),
  contactName: z.string().max(120).nullish(),
  contactTitle: z.string().max(120).nullish(),
  contactEmail: z.email().nullish(),
  note: z.string().max(5_000).nullish(),
  research: z.boolean().default(true),
});

const updateSchema = z
  .object({
    stage: z.enum(STAGES),
    assignedToId: z.string().nullable(),
    aiPaused: z.boolean(),
    lostReason: z.string().max(1_000).nullable(),
    primaryContactId: z.string().nullable(),
  })
  .partial();

const noteSchema = z.object({ body: z.string().min(1).max(10_000) });

const CSV_COLUMNS: Record<string, keyof z.infer<typeof manualSchema>> = {
  name: 'companyName', company: 'companyName', company_name: 'companyName', business: 'companyName',
  website: 'website', url: 'website', domain: 'website',
  industry: 'industry', country: 'country', city: 'city', phone: 'phone',
  contact_name: 'contactName', contact: 'contactName', title: 'contactTitle', contact_title: 'contactTitle',
  email: 'contactEmail', contact_email: 'contactEmail', notes: 'note', note: 'note',
};
const MAX_CSV_ROWS = 2_000;

@Injectable()
export class LeadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly audit: AuditLogService,
  ) {}

  /** Users without leads:read_all only see leads assigned to them. */
  private scope(user: AuthUser): Prisma.LeadWhereInput {
    return user.permissions.includes(PERMISSIONS.LEADS_READ_ALL) ? {} : { assignedToId: user.id };
  }

  async list(q: z.infer<typeof listSchema>, user: AuthUser) {
    const where: Prisma.LeadWhereInput = {
      ...this.scope(user),
      campaignId: q.campaignId,
      stage: q.stage,
      temperature: q.temperature,
      ...(q.assignedToId ? { assignedToId: q.assignedToId } : {}),
      ...(q.q
        ? { OR: [{ company: { name: { contains: q.q, mode: 'insensitive' } } }, { company: { domain: { contains: q.q.toLowerCase() } } }] }
        : {}),
    };
    const [total, items] = await Promise.all([
      this.prisma.db.lead.count({ where }),
      this.prisma.db.lead.findMany({
        where,
        orderBy: q.sort === 'score' ? [{ totalScore: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }] : { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        select: {
          id: true, stage: true, temperature: true, totalScore: true, intentScore: true, fitScore: true,
          discoverySource: true, sourceUrl: true, discoveredAt: true, qualificationReason: true, aiPaused: true,
          company: { select: { id: true, name: true, domain: true, website: true, industry: true, city: true, country: true, researchedAt: true } },
          campaign: { select: { id: true, name: true } },
          assignedTo: { select: { id: true, name: true } },
          _count: { select: { evidence: true, conversations: true } },
        },
      }),
    ]);
    return { total, page: q.page, pageSize: q.pageSize, items };
  }

  async get(id: string, user: AuthUser) {
    const lead = await this.prisma.db.lead.findFirstOrThrow({
      where: { id, ...this.scope(user) },
      include: {
        company: { include: { contacts: true, audits: { orderBy: { createdAt: 'desc' }, take: 3, select: { id: true, status: true, url: true, createdAt: true } } } },
        campaign: { select: { id: true, name: true } },
        assignedTo: { select: { id: true, name: true, email: true } },
        evidence: { orderBy: { observedAt: 'desc' } },
        matches: { include: { offering: { select: { id: true, name: true, slug: true } } }, orderBy: { fitScore: 'desc' } },
        score: true,
        notes: { include: { author: { select: { id: true, name: true } } }, orderBy: { createdAt: 'desc' } },
        agentRuns: { orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, agent: true, status: true, task: true, costUsd: true, error: true, createdAt: true } },
      },
    });
    return lead;
  }

  private async enqueueResearch(companyId: string, leadId: string, campaignId: string | null, force = false) {
    await this.queues.get(QUEUES.RESEARCH).add(
      'research',
      { companyId, leadId, campaignId: campaignId ?? undefined, force },
      { jobId: force ? `research-${leadId}-${Date.now()}` : `research-${leadId}`, priority: JOB_PRIORITY.RESEARCH },
    );
  }

  private async createOne(input: z.infer<typeof manualSchema>, user: AuthUser, source: 'MANUAL' | 'CSV_IMPORT') {
    if (input.campaignId && !(await this.prisma.db.campaign.findUnique({ where: { id: input.campaignId }, select: { id: true } }))) {
      throw new BadRequestException('Campaign not found');
    }
    const result = await this.prisma.db.$transaction(async (tx) => {
      const r = await upsertCompanyAndLead(
        tx,
        { name: input.companyName, website: input.website, industry: input.industry, country: input.country, city: input.city, phone: input.phone },
        { campaignId: input.campaignId, source, qualificationReason: source === 'MANUAL' ? 'Added manually' : 'Imported from CSV' },
      );
      if (input.contactEmail || input.contactName) {
        const contactId = await upsertContact(tx, r.companyId, {
          fullName: input.contactName, title: input.contactTitle, email: input.contactEmail, source, isDecisionMaker: null,
        });
        if (contactId && r.leadCreated) await tx.lead.update({ where: { id: r.leadId }, data: { primaryContactId: contactId } });
      }
      if (input.note) await tx.note.create({ data: { leadId: r.leadId, authorId: user.id, body: input.note } });
      return r;
    });
    if (input.research && input.website && result.leadCreated) await this.enqueueResearch(result.companyId, result.leadId, input.campaignId ?? null);
    return result;
  }

  async createManual(input: z.infer<typeof manualSchema>, user: AuthUser) {
    const r = await this.createOne(input, user, 'MANUAL');
    await this.audit.record({ actorUserId: user.id, action: 'lead.create_manual', entityType: 'Lead', entityId: r.leadId });
    return r;
  }

  async importCsv(file: Express.Multer.File | undefined, campaignId: string | undefined, research: boolean, user: AuthUser) {
    if (!file) throw new BadRequestException('No file uploaded (field name "file")');
    let rows: Record<string, string>[];
    try {
      rows = parseCsv(file.buffer, { columns: (h: string[]) => h.map((c) => c.trim().toLowerCase().replace(/\s+/g, '_')), skip_empty_lines: true, trim: true, bom: true, relax_column_count: true });
    } catch (err) {
      throw new BadRequestException(`Could not parse CSV: ${(err as Error).message}`);
    }
    if (rows.length > MAX_CSV_ROWS) throw new BadRequestException(`At most ${MAX_CSV_ROWS} rows per import`);

    const results = { rows: rows.length, created: 0, existing: 0, failed: [] as { row: number; error: string }[] };
    for (const [i, row] of rows.entries()) {
      const mapped: Record<string, unknown> = { campaignId: campaignId ?? null, research };
      for (const [col, value] of Object.entries(row)) {
        const field = CSV_COLUMNS[col];
        if (field && value) mapped[field] = value;
      }
      const parsed = manualSchema.safeParse(mapped);
      if (!parsed.success) {
        results.failed.push({ row: i + 2, error: parsed.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ') });
        continue;
      }
      try {
        const r = await this.createOne(parsed.data, user, 'CSV_IMPORT');
        if (r.leadCreated) results.created++;
        else results.existing++;
      } catch (err) {
        results.failed.push({ row: i + 2, error: (err as Error).message.slice(0, 200) });
      }
    }
    await this.audit.record({ actorUserId: user.id, action: 'lead.import_csv', metadata: { ...results, failed: results.failed.length, campaignId } });
    return results;
  }

  async update(id: string, input: z.infer<typeof updateSchema>, user: AuthUser) {
    await this.prisma.db.lead.findFirstOrThrow({ where: { id, ...this.scope(user) }, select: { id: true } });
    if (input.assignedToId !== undefined && !user.permissions.includes(PERMISSIONS.LEADS_ASSIGN)) {
      throw new ForbiddenException('Missing permission: leads:assign');
    }
    const lead = await this.prisma.db.lead.update({ where: { id }, data: input });
    await this.audit.record({ actorUserId: user.id, action: 'lead.update', entityType: 'Lead', entityId: id, metadata: input as Prisma.InputJsonValue });
    return lead;
  }

  async addNote(id: string, body: string, user: AuthUser) {
    await this.prisma.db.lead.findFirstOrThrow({ where: { id, ...this.scope(user) }, select: { id: true } });
    return this.prisma.db.note.create({ data: { leadId: id, authorId: user.id, body } });
  }

  async research(id: string, user: AuthUser) {
    const lead = await this.prisma.db.lead.findFirstOrThrow({ where: { id, ...this.scope(user) }, select: { id: true, companyId: true, campaignId: true } });
    await this.enqueueResearch(lead.companyId, lead.id, lead.campaignId, true);
    await this.audit.record({ actorUserId: user.id, action: 'lead.research', entityType: 'Lead', entityId: id });
    return { queued: true };
  }
}

@Controller('leads')
export class LeadsController {
  constructor(private readonly leads: LeadsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  list(@Query(new ZodPipe(listSchema)) q: z.infer<typeof listSchema>, @CurrentUser() user: AuthUser) {
    return this.leads.list(q, user);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.LEADS_READ)
  get(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.leads.get(id, user);
  }

  @Post('manual')
  @RequirePermissions(PERMISSIONS.LEADS_WRITE)
  manual(@Body(new ZodPipe(manualSchema)) body: z.infer<typeof manualSchema>, @CurrentUser() user: AuthUser) {
    return this.leads.createManual(body, user);
  }

  @Post('import')
  @RequirePermissions(PERMISSIONS.LEADS_WRITE)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 2 * 1024 * 1024, files: 1 } }))
  import(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body(new ZodPipe(z.object({ campaignId: z.string().optional(), research: z.enum(['true', 'false']).default('true') })))
    body: { campaignId?: string; research: 'true' | 'false' },
    @CurrentUser() user: AuthUser,
  ) {
    return this.leads.importCsv(file, body.campaignId, body.research === 'true', user);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.LEADS_WRITE)
  update(@Param('id') id: string, @Body(new ZodPipe(updateSchema)) body: z.infer<typeof updateSchema>, @CurrentUser() user: AuthUser) {
    return this.leads.update(id, body, user);
  }

  @Post(':id/notes')
  @RequirePermissions(PERMISSIONS.LEADS_WRITE)
  note(@Param('id') id: string, @Body(new ZodPipe(noteSchema)) body: z.infer<typeof noteSchema>, @CurrentUser() user: AuthUser) {
    return this.leads.addNote(id, body.body, user);
  }

  @Post(':id/research')
  @HttpCode(202)
  @RequirePermissions(PERMISSIONS.LEADS_WRITE)
  research(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.leads.research(id, user);
  }
}

@Module({ controllers: [LeadsController], providers: [LeadsService] })
export class LeadsModule {}
