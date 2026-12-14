import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { JsonRequest, LlmProvider, StructuredRequest } from '../types';
import { parseModelRef, RouterProvider } from './router-provider';
import { AiService, EMBEDDING_DIMENSIONS } from '../ai-service';
import { isHashEmbedding, LOCAL_EMBEDDING_MODEL } from './mock-provider';
import { parseDataUrl, ProviderNotConfiguredError, strictJsonSchema } from './shared';

function fake(name: string): LlmProvider & { seen: string[] } {
  const seen: string[] = [];
  return {
    name,
    isMock: false,
    seen,
    async generateStructured<T>(req: StructuredRequest<T>) {
      seen.push(req.model);
      return { data: req.schema.parse({ ok: true }), usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 }, model: `${name}:${req.model}` };
    },
    async generateJson(req: JsonRequest) {
      seen.push(req.model);
      return { data: {}, usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 }, model: req.model };
    },
    async embed(texts: string[], model: string) {
      seen.push(model);
      return { vectors: texts.map(() => [0]), usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 }, model };
    },
  };
}

const req = { instructions: 'i', input: 'x', schema: z.object({ ok: z.boolean() }), schemaName: 's', maxOutputTokens: 10 };

describe('parseModelRef', () => {
  it('reads provider:model', () => {
    expect(parseModelRef('anthropic:claude-sonnet-5-5')).toEqual({ provider: 'anthropic', model: 'claude-sonnet-5-5' });
    expect(parseModelRef('gemini:some-model')).toEqual({ provider: 'gemini', model: 'some-model' });
  });

  it('treats bare names as OpenAI so old settings keep working', () => {
    expect(parseModelRef('gpt-6.1-terra')).toEqual({ provider: 'openai', model: 'gpt-6.1-terra' });
  });

  it('does not mistake an unknown prefix for a provider', () => {
    expect(parseModelRef('ft:gpt-6-luna:org')).toEqual({ provider: 'openai', model: 'ft:gpt-6-luna:org' });
  });
});

describe('RouterProvider', () => {
  it('sends each call to the provider named in the model and strips the prefix', async () => {
    const openai = fake('openai');
    const anthropic = fake('anthropic');
    const router = new RouterProvider({ openai, anthropic });
    await router.generateStructured({ ...req, model: 'anthropic:claude-haiku-5-5' });
    await router.generateStructured({ ...req, model: 'gpt-6-luna' });
    await router.embed(['a'], 'openai:text-embedding-3-small', 1536);
    expect(anthropic.seen).toEqual(['claude-haiku-5-5']);
    expect(openai.seen).toEqual(['gpt-6-luna', 'text-embedding-3-small']);
    expect(router.configured).toEqual(['openai', 'anthropic']);
  });

  it('names the missing key when a route points at an unconfigured provider', async () => {
    const router = new RouterProvider({ openai: fake('openai') });
    await expect(router.generateStructured({ ...req, model: 'gemini:x' })).rejects.toThrow(ProviderNotConfiguredError);
    await expect(router.generateStructured({ ...req, model: 'gemini:x' })).rejects.toThrow(/GEMINI_API_KEY/);
  });
});

describe('provider helpers', () => {
  it('builds one strict schema for every provider', () => {
    const s = strictJsonSchema(z.object({ a: z.string(), b: z.number().nullable() }), 'thing') as { required: string[]; additionalProperties: boolean };
    expect(s.required).toEqual(['a', 'b']);
    expect(s.additionalProperties).toBe(false);
  });

  it('splits data URLs', () => {
    expect(parseDataUrl('data:image/png;base64,QUJD')).toEqual({ mimeType: 'image/png', data: 'QUJD' });
    expect(parseDataUrl('https://example.com/a.png')).toBeNull();
  });
});

describe('local hash embeddings (live mode with no embedding provider)', () => {
  it('embeds without calling any provider and tags vectors with the local model', async () => {
    const anthropic = fake('anthropic');
    const settings = {
      get: async (key: string) =>
        key === 'ai.modelRouting'
          ? { background: 'anthropic:claude-haiku-5-5', standard: 'anthropic:claude-sonnet-5-5', complex: 'anthropic:claude-opus-5-5', embedding: LOCAL_EMBEDDING_MODEL, embeddingDimensions: EMBEDDING_DIMENSIONS }
          : {},
    };
    // Prisma is never touched on this path: no usage row for a free, local computation.
    const ai = new AiService({} as never, new RouterProvider({ anthropic }), settings as never);
    const { vectors, model } = await ai.embed(['Appzeto Food ordering app', 'cloud kitchen'], 'knowledge.query');
    expect(model).toBe(LOCAL_EMBEDDING_MODEL);
    expect(vectors).toHaveLength(2);
    expect(vectors[0]).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(anthropic.seen).toEqual([]);
    expect(isHashEmbedding(model)).toBe(true);
  });
});
