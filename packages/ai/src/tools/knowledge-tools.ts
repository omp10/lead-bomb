import type { PrismaClient } from '@appzeto/database';
import { z } from 'zod';
import type { AiService } from '../ai-service';
import { retrieve } from '../rag/store';
import { defineTool } from './registry';

/** `search_knowledge`: approved-knowledge lookup for agents that talk about Appzeto's offerings. */
export function searchKnowledgeTool(prisma: PrismaClient, ai: AiService) {
  return defineTool({
    name: 'search_knowledge',
    description:
      "Search the company's approved knowledge base (products, services, pricing guidance, policies, FAQs, case studies). Use before answering any product-specific question.",
    input: z.object({
      query: z.string().min(2).max(500),
      kinds: z
        .array(z.enum(['PRODUCT_DOC', 'SERVICE_DOC', 'PRICING', 'SALES_POLICY', 'FEATURE', 'CASE_STUDY', 'PORTFOLIO', 'FAQ', 'TECHNICAL', 'NEGOTIATION', 'OBJECTION_HANDLING', 'COMPANY', 'OTHER']))
        .max(5)
        .optional(),
    }),
    allowedAgents: ['CONVERSATION', 'MATCHING', 'FOLLOW_UP', 'MEETING', 'RESEARCH'],
    sideEffect: false,
    handler: async ({ query, kinds }, ctx) => {
      const results = await retrieve(prisma, ai, query, {
        k: 4,
        approvedOnly: true,
        kinds,
        context: { agentRunId: ctx.agentRunId, leadId: ctx.leadId, campaignId: ctx.campaignId },
      });
      return results.map((r) => ({ title: r.title, kind: r.kind, content: r.content, similarity: Math.round(r.similarity * 100) / 100 }));
    },
  });
}
