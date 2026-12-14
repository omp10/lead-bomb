import { createHash } from 'node:crypto';
import { Prisma, type KnowledgeKind, type PrismaClient } from '@appzeto/database';
import { safeFetch } from '@appzeto/shared';
import type { AiService, UsageContext } from '../ai-service';
import { chunkText } from './chunker';
import { extractReadableText } from './html';
import { isHashEmbedding, MOCK_EMBEDDING_MODEL } from '../providers/mock-provider';

const toVectorLiteral = (v: number[]) => `[${v.map((x) => (Number.isFinite(x) ? x.toFixed(7) : '0')).join(',')}]`;
export const contentHash = (s: string) => createHash('sha256').update(s).digest('hex');

export interface IngestResult {
  chunks: number;
  embeddingModel: string;
  skipped: boolean;
}

/**
 * Processes one knowledge document: fetch (URL sources), chunk, embed, and atomically
 * replace its chunks. Re-processing unchanged content with the same embedding model is a no-op.
 */
export async function ingestDocument(
  prisma: PrismaClient,
  ai: AiService,
  documentId: string,
  context?: UsageContext,
  opts: { force?: boolean } = {},
): Promise<IngestResult> {
  const doc = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: documentId } });
  await prisma.knowledgeDocument.update({ where: { id: documentId }, data: { status: 'PROCESSING', error: null } });

  let content = doc.content ?? '';
  let title = doc.title;
  if (doc.source === 'URL' && doc.sourceUrl) {
    const page = await safeFetch(doc.sourceUrl, { acceptTypes: ['text/html', 'text/plain', 'application/xhtml'] });
    if (page.status >= 400) throw new Error(`Fetching ${doc.sourceUrl} returned HTTP ${page.status}`);
    const extracted = page.contentType.includes('html') ? extractReadableText(page.body) : { title: '', text: page.body };
    content = extracted.text;
    if (!title || title === doc.sourceUrl) title = extracted.title || title;
  }
  content = content.trim();
  if (!content) throw new Error('Document has no text content');

  const hash = contentHash(content);
  const routing = await ai.settings.get('ai.modelRouting');
  const expectedModel = ai.isMock ? MOCK_EMBEDDING_MODEL : routing.embedding;
  const existing = await prisma.knowledgeChunk.findFirst({ where: { documentId }, select: { embeddingModel: true } });
  if (!opts.force && doc.status === 'READY' && doc.contentHash === hash && existing?.embeddingModel === expectedModel) {
    await prisma.knowledgeDocument.update({ where: { id: documentId }, data: { status: 'READY' } });
    return { chunks: await prisma.knowledgeChunk.count({ where: { documentId } }), embeddingModel: expectedModel, skipped: true };
  }

  const chunks = chunkText(title, content);
  // Embedding happens outside the transaction so a slow API call does not hold locks.
  const { vectors, model } = await ai.embed(chunks.map((c) => c.content), 'knowledge.embed', context);

  await prisma.$transaction(async (tx) => {
    await tx.knowledgeChunk.deleteMany({ where: { documentId } });
    for (const [i, c] of chunks.entries()) {
      await tx.$executeRaw`
        INSERT INTO "KnowledgeChunk" ("id", "documentId", "chunkIndex", "content", "tokenCount", "metadata", "embedding", "embeddingModel")
        VALUES (${`${documentId}_${c.index}_${hash.slice(0, 8)}`}, ${documentId}, ${c.index}, ${c.content}, ${c.tokenCount},
                ${JSON.stringify({ headings: c.headings })}::jsonb, ${toVectorLiteral(vectors[i]!)}::vector, ${model})`;
    }
    await tx.knowledgeDocument.update({
      where: { id: documentId },
      data: { status: 'READY', title, content, contentHash: hash, error: null },
    });
  });
  return { chunks: chunks.length, embeddingModel: model, skipped: false };
}

export interface RetrieveOptions {
  k?: number;
  /** Prospect-facing use must keep this true (the default). */
  approvedOnly?: boolean;
  kinds?: KnowledgeKind[];
  offeringIds?: string[];
  /** Drop weak matches (cosine similarity, 0–1). */
  minSimilarity?: number;
  context?: UsageContext;
}

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  title: string;
  kind: KnowledgeKind;
  offeringId: string | null;
  sourceUrl: string | null;
  content: string;
  similarity: number;
}

/** Semantic search over the knowledge base. Only chunks embedded with the current model are compared. */
export async function retrieve(prisma: PrismaClient, ai: AiService, query: string, opts: RetrieveOptions = {}): Promise<RetrievedChunk[]> {
  const { k = 5, approvedOnly = true, kinds = [], offeringIds = [] } = opts;
  const { vectors, model } = await ai.embed([query], 'knowledge.query', opts.context);
  const minSimilarity = opts.minSimilarity ?? (isHashEmbedding(model) ? 0.05 : 0.25);
  const vector = toVectorLiteral(vectors[0]!);

  const rows = await prisma.$queryRaw<RetrievedChunk[]>`
    SELECT c."id" AS "chunkId", c."documentId", d."title", d."kind", d."offeringId", d."sourceUrl", c."content",
           (1 - (c."embedding" <=> ${vector}::vector))::float8 AS "similarity"
    FROM "KnowledgeChunk" c
    JOIN "KnowledgeDocument" d ON d."id" = c."documentId"
    WHERE d."isActive" = true
      AND d."status" = 'READY'
      AND c."embedding" IS NOT NULL
      AND c."embeddingModel" = ${model}
      ${approvedOnly ? Prisma.sql`AND d."isApproved" = true` : Prisma.empty}
      ${kinds.length ? Prisma.sql`AND d."kind"::text = ANY(${kinds}::text[])` : Prisma.empty}
      ${offeringIds.length ? Prisma.sql`AND d."offeringId" = ANY(${offeringIds}::text[])` : Prisma.empty}
    ORDER BY c."embedding" <=> ${vector}::vector
    LIMIT ${Math.min(Math.max(k, 1), 20)}`;
  return rows.filter((r) => r.similarity >= minSimilarity);
}
