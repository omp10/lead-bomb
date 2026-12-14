import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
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
import { Throttle } from '@nestjs/throttler';
import { type AiService, answerFromKnowledge, contentHash, extractReadableText, offeringToKnowledge, retrieve } from '@appzeto/ai';
import type { KnowledgeKind, Prisma } from '@appzeto/database';
import { assertSafeUrl, PERMISSIONS, QUEUES, JOB_PRIORITY, UnsafeUrlError } from '@appzeto/shared';
import { z } from 'zod';
import { type AuthUser, CurrentUser, RequirePermissions } from '../common/auth.decorators';
import { AuditLogService } from '../common/audit-log.service';
import { ZodPipe } from '../common/zod';
import { AI_SERVICE, QueueService } from '../infra/ai.module';
import { PrismaService } from '../infra/prisma.service';

const KINDS = [
  'PRODUCT_DOC', 'SERVICE_DOC', 'PRICING', 'SALES_POLICY', 'FEATURE', 'CASE_STUDY', 'PORTFOLIO',
  'FAQ', 'TECHNICAL', 'NEGOTIATION', 'OBJECTION_HANDLING', 'COMPANY', 'OTHER',
] as const satisfies readonly KnowledgeKind[];

const common = {
  title: z.string().min(1).max(200),
  kind: z.enum(KINDS),
  offeringId: z.string().nullish(),
  /** New documents start unapproved; only approved ones reach prospects. */
  isApproved: z.boolean().default(false),
};
const textSchema = z.object({ ...common, content: z.string().min(1).max(500_000) });
const urlSchema = z.object({ ...common, title: z.string().max(200).optional(), url: z.url() });
const uploadFieldsSchema = z.object({
  title: z.string().max(200).optional(),
  kind: z.enum(KINDS),
  offeringId: z.string().optional(),
  isApproved: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
});
const updateSchema = z
  .object({
    title: z.string().min(1).max(200),
    kind: z.enum(KINDS),
    content: z.string().min(1).max(500_000),
    offeringId: z.string().nullable(),
    isApproved: z.boolean(),
    isActive: z.boolean(),
  })
  .partial();
const listSchema = z.object({
  kind: z.enum(KINDS).optional(),
  status: z.enum(['PENDING', 'PROCESSING', 'READY', 'FAILED']).optional(),
  q: z.string().max(200).optional(),
});
const searchSchema = z.object({
  query: z.string().min(2).max(1_000),
  k: z.number().int().min(1).max(20).default(5),
  approvedOnly: z.boolean().default(true),
  kinds: z.array(z.enum(KINDS)).default([]),
});
const askSchema = z.object({ question: z.string().min(2).max(2_000) });

const TEXT_TYPES = ['text/plain', 'text/markdown', 'text/html', 'text/csv', 'application/json', 'text/x-markdown'];
const TEXT_EXTENSIONS = /\.(txt|md|markdown|html?|csv|json)$/i;

@Injectable()
export class KnowledgeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly audit: AuditLogService,
    @Inject(AI_SERVICE) private readonly ai: AiService,
  ) {}

  list(q: z.infer<typeof listSchema>) {
    return this.prisma.db.knowledgeDocument.findMany({
      where: {
        kind: q.kind,
        status: q.status,
        ...(q.q ? { title: { contains: q.q, mode: 'insensitive' as const } } : {}),
      },
      select: {
        id: true, title: true, kind: true, source: true, sourceUrl: true, status: true, isApproved: true,
        isActive: true, version: true, offeringId: true, error: true, updatedAt: true,
        _count: { select: { chunks: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });
  }

  get(id: string) {
    return this.prisma.db.knowledgeDocument.findUniqueOrThrow({
      where: { id },
      include: {
        chunks: { select: { chunkIndex: true, tokenCount: true, embeddingModel: true, content: true }, orderBy: { chunkIndex: 'asc' } },
      },
    });
  }

  async createFromText(input: z.infer<typeof textSchema>, userId: string, source: 'TEXT' | 'UPLOAD' = 'TEXT', mimeType?: string) {
    const doc = await this.prisma.db.knowledgeDocument.create({
      data: {
        title: input.title,
        kind: input.kind,
        source,
        mimeType,
        content: input.content,
        contentHash: contentHash(input.content),
        offeringId: input.offeringId ?? null,
        isApproved: input.isApproved,
        createdById: userId,
      },
    });
    await this.afterChange(doc.id, doc.version, userId, 'knowledge.create');
    return doc;
  }

  async createFromUrl(input: z.infer<typeof urlSchema>, userId: string) {
    try {
      assertSafeUrl(input.url);
    } catch (err) {
      if (err instanceof UnsafeUrlError) throw new BadRequestException(err.message);
      throw err;
    }
    const doc = await this.prisma.db.knowledgeDocument.create({
      data: {
        title: input.title || input.url,
        kind: input.kind,
        source: 'URL',
        sourceUrl: input.url,
        contentHash: '',
        offeringId: input.offeringId ?? null,
        isApproved: input.isApproved,
        createdById: userId,
      },
    });
    await this.afterChange(doc.id, doc.version, userId, 'knowledge.create');
    return doc;
  }

  async createFromUpload(file: Express.Multer.File | undefined, fields: z.infer<typeof uploadFieldsSchema>, userId: string) {
    if (!file) throw new BadRequestException('No file uploaded (field name "file")');
    if (!TEXT_TYPES.includes(file.mimetype) && !TEXT_EXTENSIONS.test(file.originalname)) {
      throw new BadRequestException('Supported files: .txt, .md, .html, .csv, .json. PDF and Word are not supported yet; paste their text instead.');
    }
    const raw = file.buffer.toString('utf8');
    const isHtml = file.mimetype === 'text/html' || /\.html?$/i.test(file.originalname);
    const extracted = isHtml ? extractReadableText(raw) : undefined;
    const content = (extracted?.text ?? raw).trim();
    if (!content) throw new BadRequestException('File contains no text');
    return this.createFromText(
      {
        title: fields.title || extracted?.title || file.originalname,
        kind: fields.kind,
        content,
        offeringId: fields.offeringId,
        isApproved: fields.isApproved,
      },
      userId,
      'UPLOAD',
      file.mimetype,
    );
  }

  async update(id: string, input: z.infer<typeof updateSchema>, userId: string) {
    const current = await this.prisma.db.knowledgeDocument.findUniqueOrThrow({ where: { id } });
    const contentChanged = input.content !== undefined && contentHash(input.content) !== current.contentHash;
    const doc = await this.prisma.db.knowledgeDocument.update({
      where: { id },
      data: {
        ...input,
        ...(contentChanged ? { contentHash: contentHash(input.content!), version: { increment: 1 }, status: 'PENDING' } : {}),
      },
    });
    // A new title changes every chunk's heading prefix, so re-embed for that too.
    if (contentChanged || (input.title && input.title !== current.title)) {
      await this.afterChange(doc.id, doc.version, userId, 'knowledge.update', Object.keys(input));
    } else {
      await this.audit.record({ actorUserId: userId, action: 'knowledge.update', entityType: 'KnowledgeDocument', entityId: id, metadata: { fields: Object.keys(input) } });
    }
    return doc;
  }

  async reprocess(id: string, userId: string) {
    const doc = await this.prisma.db.knowledgeDocument.update({ where: { id }, data: { status: 'PENDING', error: null } });
    await this.afterChange(doc.id, doc.version, userId, 'knowledge.reprocess', undefined, true);
    return { queued: true };
  }

  /** Re-embed every active document, e.g. after switching AI_MODE or the embedding model. */
  async reindexAll(userId: string) {
    const docs = await this.prisma.db.knowledgeDocument.findMany({ where: { isActive: true }, select: { id: true, version: true } });
    await this.prisma.db.knowledgeDocument.updateMany({ where: { isActive: true }, data: { status: 'PENDING', error: null } });
    for (const d of docs) await this.enqueue(d.id, d.version, true);
    await this.audit.record({ actorUserId: userId, action: 'knowledge.reindex_all', metadata: { documents: docs.length } });
    return { queued: docs.length };
  }

  async remove(id: string, userId: string) {
    await this.prisma.db.knowledgeDocument.delete({ where: { id } });
    await this.audit.record({ actorUserId: userId, action: 'knowledge.delete', entityType: 'KnowledgeDocument', entityId: id });
  }

  /** Mirror the product/service catalogue into the knowledge base (idempotent). */
  async syncOfferings(userId: string) {
    const offerings = await this.prisma.db.offering.findMany({ include: { caseStudies: true } });
    let created = 0;
    let updated = 0;
    for (const offering of offerings) {
      const k = offeringToKnowledge(offering);
      const hash = contentHash(k.content);
      const existing = await this.prisma.db.knowledgeDocument.findFirst({ where: { offeringId: offering.id, source: 'SEED' } });
      if (!existing) {
        const doc = await this.prisma.db.knowledgeDocument.create({
          data: { ...k, source: 'SEED', offeringId: offering.id, contentHash: hash, createdById: userId },
        });
        await this.enqueue(doc.id, doc.version);
        created++;
      } else if (existing.contentHash !== hash || existing.isApproved !== k.isApproved || existing.isActive !== k.isActive) {
        const doc = await this.prisma.db.knowledgeDocument.update({
          where: { id: existing.id },
          data: { ...k, contentHash: hash, ...(existing.contentHash !== hash ? { version: { increment: 1 }, status: 'PENDING' } : {}) },
        });
        if (existing.contentHash !== hash) await this.enqueue(doc.id, doc.version);
        updated++;
      }
    }
    await this.audit.record({ actorUserId: userId, action: 'knowledge.sync_offerings', metadata: { created, updated } });
    return { offerings: offerings.length, created, updated };
  }

  search(input: z.infer<typeof searchSchema>) {
    return retrieve(this.prisma.db, this.ai, input.query, { k: input.k, approvedOnly: input.approvedOnly, kinds: input.kinds });
  }

  ask(question: string) {
    return answerFromKnowledge(this.prisma.db, this.ai, question);
  }

  private async afterChange(id: string, version: number, userId: string, action: string, fields?: string[], force = false) {
    await this.enqueue(id, version, force);
    await this.audit.record({
      actorUserId: userId,
      action,
      entityType: 'KnowledgeDocument',
      entityId: id,
      metadata: (fields ? { fields } : undefined) as Prisma.InputJsonValue | undefined,
    });
  }

  private async enqueue(documentId: string, version: number, force = false) {
    // jobId dedupes repeated requests for the same version; `force` allows manual retries.
    await this.queues.get(QUEUES.DOCUMENT_PROCESSING).add(
      'ingest',
      { documentId, force },
      { jobId: force ? `doc-${documentId}-v${version}-${Date.now()}` : `doc-${documentId}-v${version}`, priority: JOB_PRIORITY.MAINTENANCE },
    );
  }
}

@Controller('knowledge')
export class KnowledgeController {
  constructor(private readonly knowledge: KnowledgeService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_READ)
  list(@Query(new ZodPipe(listSchema)) q: z.infer<typeof listSchema>) {
    return this.knowledge.list(q);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_READ)
  get(@Param('id') id: string) {
    return this.knowledge.get(id);
  }

  @Post('text')
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_MANAGE)
  createText(@Body(new ZodPipe(textSchema)) body: z.infer<typeof textSchema>, @CurrentUser() user: AuthUser) {
    return this.knowledge.createFromText(body, user.id);
  }

  @Post('url')
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_MANAGE)
  createUrl(@Body(new ZodPipe(urlSchema)) body: z.infer<typeof urlSchema>, @CurrentUser() user: AuthUser) {
    return this.knowledge.createFromUrl(body, user.id);
  }

  @Post('upload')
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_MANAGE)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  upload(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body(new ZodPipe(uploadFieldsSchema)) fields: z.infer<typeof uploadFieldsSchema>,
    @CurrentUser() user: AuthUser,
  ) {
    return this.knowledge.createFromUpload(file, fields, user.id);
  }

  @Post('sync-offerings')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_MANAGE)
  sync(@CurrentUser() user: AuthUser) {
    return this.knowledge.syncOfferings(user.id);
  }

  @Post('reindex-all')
  @HttpCode(202)
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_MANAGE)
  reindexAll(@CurrentUser() user: AuthUser) {
    return this.knowledge.reindexAll(user.id);
  }

  @Post('search')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_READ)
  search(@Body(new ZodPipe(searchSchema)) body: z.infer<typeof searchSchema>) {
    return this.knowledge.search(body);
  }

  @Post('ask')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_READ)
  ask(@Body(new ZodPipe(askSchema)) body: z.infer<typeof askSchema>) {
    return this.knowledge.ask(body.question);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_MANAGE)
  update(@Param('id') id: string, @Body(new ZodPipe(updateSchema)) body: z.infer<typeof updateSchema>, @CurrentUser() user: AuthUser) {
    return this.knowledge.update(id, body, user.id);
  }

  @Post(':id/reprocess')
  @HttpCode(202)
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_MANAGE)
  reprocess(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.knowledge.reprocess(id, user.id);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_MANAGE)
  async remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    await this.knowledge.remove(id, user.id);
  }
}

@Module({ controllers: [KnowledgeController], providers: [KnowledgeService], exports: [KnowledgeService] })
export class KnowledgeModule {}
