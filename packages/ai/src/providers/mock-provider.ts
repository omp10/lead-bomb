import type { EmbeddingResult, JsonRequest, JsonResult, LlmProvider, StructuredRequest, StructuredResult } from '../types';
import { estimateTokens } from '../tokens';

/**
 * DEVELOPMENT MOCK — not AI. Used when AI_MODE=mock so the pipeline can be built and
 * tested with no API key and no cost.
 *
 * - Embeddings: a deterministic hashed bag-of-words (word + bigram features), L2-normalised.
 *   Retrieval then behaves like keyword search, which is enough to exercise the RAG plumbing.
 *   Vectors are tagged with model `mock-hash-embedding` and never mixed with real vectors.
 * - Structured output: callers must pass a `mock` function that builds a schema-valid result
 *   (clearly marked as mock). Without one the call fails instead of inventing output.
 */
export const MOCK_EMBEDDING_MODEL = 'mock-hash-embedding';
/**
 * Free, offline embeddings for live mode when no provider with an embedding model is configured
 * (Anthropic has none). Same hashing as mock mode: matches shared words, not meaning.
 * Set `ai.modelRouting.embedding` to this value to use it.
 */
export const LOCAL_EMBEDDING_MODEL = 'local:hash-embedding';

/** Hash-based vectors score lower than real embeddings, so retrieval uses a lower similarity floor. */
export const isHashEmbedding = (model: string) => model === MOCK_EMBEDDING_MODEL || model === LOCAL_EMBEDDING_MODEL;
export const MOCK_CHAT_MODEL = 'mock-llm';

export class MockNotConfiguredError extends Error {
  constructor(schemaName: string) {
    super(`AI_MODE=mock and no mock output is defined for "${schemaName}". Set AI_MODE=live with an OPENAI_API_KEY.`);
    this.name = 'MockNotConfiguredError';
  }
}

export interface MockableRequest<T> extends StructuredRequest<T> {
  mock?: (req: StructuredRequest<T>) => T;
}

function fnv1a(str: string, seed = 0x811c9dc5): number {
  let h = seed;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'for', 'is', 'are', 'on', 'with', 'we', 'you', 'it', 'be', 'as', 'by', 'at', 'this', 'that']);

export function hashEmbedding(text: string, dimensions: number): number[] {
  const vec = new Array<number>(dimensions).fill(0);
  // Crude plural folding ("discounts" → "discount") so keyword overlap survives simple inflection.
  const fold = (w: string) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
  const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !STOP.has(w)).map(fold);
  const features = [...words, ...words.slice(1).map((w, i) => `${words[i]}_${w}`)];
  for (const f of features) {
    const h = fnv1a(f);
    const sign = fnv1a(f, 0x9747b28c) & 1 ? 1 : -1;
    vec[h % dimensions]! += sign;
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

export class MockProvider implements LlmProvider {
  readonly name = 'mock';
  readonly isMock = true;

  async generateStructured<T>(req: MockableRequest<T>): Promise<StructuredResult<T>> {
    if (!req.mock) throw new MockNotConfiguredError(req.schemaName);
    const data = req.schema.parse(req.mock(req));
    return {
      data,
      usage: { inputTokens: estimateTokens(req.instructions + req.input), cachedInputTokens: 0, outputTokens: 0 },
      model: MOCK_CHAT_MODEL,
    };
  }

  async generateJson(_req: JsonRequest): Promise<JsonResult> {
    throw new Error('The mock provider cannot replay recorded requests: set AI_MODE=live and a provider API key');
  }

  async embed(texts: string[], _model: string, dimensions: number): Promise<EmbeddingResult> {
    return {
      vectors: texts.map((t) => hashEmbedding(t, dimensions)),
      usage: { inputTokens: texts.reduce((s, t) => s + estimateTokens(t), 0), cachedInputTokens: 0, outputTokens: 0 },
      model: MOCK_EMBEDDING_MODEL,
    };
  }
}
