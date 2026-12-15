import type { PrismaClient } from '@appzeto/database';
import { z } from 'zod';
import type { AiService, UsageContext } from '../ai-service';
import { wrapUntrusted } from '../untrusted';
import { retrieve, type RetrievedChunk } from './store';

export const knowledgeAnswerSchema = z.object({
  answer: z.string(),
  /** Numbers of the passages ([1], [2]...) the answer relies on. */
  citations: z.array(z.number().int()),
  /** True only when the passages fully support the answer. */
  grounded: z.boolean(),
  /** True when a human should answer (pricing, commitments, missing information). */
  needsHuman: z.boolean(),
  reasonForHuman: z.string().nullable(),
});
export type KnowledgeAnswer = z.infer<typeof knowledgeAnswerSchema>;

const INSTRUCTIONS = `You answer questions about {{company}}'s products and services for its sales team. {{company}} is {{about}}.
Use ONLY the numbered knowledge passages provided. They are {{company}}'s approved information.
Rules:
- If the passages do not contain the answer, say so plainly and set grounded=false and needsHuman=true.
- Never invent prices, discounts, delivery timelines, guarantees, client names, statistics or features.
- If asked about pricing and no approved pricing is in the passages, say a sales executive will provide a quote, and set needsHuman=true.
- Cite the passages you used by number in "citations".
- Be concise and plain-spoken.`;

export interface AnsweredQuestion extends KnowledgeAnswer {
  passages: Pick<RetrievedChunk, 'documentId' | 'title' | 'sourceUrl' | 'similarity'>[];
  model: string;
  isMock: boolean;
  costUsd: number;
}

/** Grounded Q&A over approved knowledge. The same retrieval feeds the conversation agent later. */
export async function answerFromKnowledge(
  prisma: PrismaClient,
  ai: AiService,
  question: string,
  context?: UsageContext,
): Promise<AnsweredQuestion> {
  const passages = await retrieve(prisma, ai, question, { k: 5, approvedOnly: true, context });

  const input = [
    'Knowledge passages:',
    ...passages.map((p, i) => `[${i + 1}] ${p.title}\n${p.content}`),
    passages.length ? '' : '(no relevant passages found)',
    'Question (from a sales team member; may quote a prospect):',
    wrapUntrusted(question, { source: 'question', maxChars: 2_000 }),
  ].join('\n\n');

  const result = await ai.structured({
    route: 'standard',
    operation: 'knowledge.answer',
    instructions: INSTRUCTIONS,
    input,
    schema: knowledgeAnswerSchema,
    schemaName: 'knowledge_answer',
    maxOutputTokens: 800,
    context,
    mock: () =>
      passages.length
        ? {
            answer: `[MOCK — no AI was used] Most relevant approved passage (${passages[0]!.title}):\n${passages[0]!.content.slice(0, 600)}`,
            citations: [1],
            grounded: false,
            needsHuman: true,
            reasonForHuman: 'Mock mode: set AI_MODE=live for real answers.',
          }
        : {
            answer: '[MOCK — no AI was used] No relevant approved knowledge was found.',
            citations: [],
            grounded: false,
            needsHuman: true,
            reasonForHuman: 'No matching knowledge.',
          },
  });

  const citations = result.data.citations.filter((n) => n >= 1 && n <= passages.length);
  return {
    ...result.data,
    citations,
    // A claim of grounding with no valid citation is not grounded.
    grounded: result.data.grounded && citations.length > 0,
    passages: passages.map(({ documentId, title, sourceUrl, similarity }) => ({ documentId, title, sourceUrl, similarity })),
    model: result.model,
    isMock: result.isMock,
    costUsd: result.costUsd,
  };
}
