import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';
import type { EmbeddingResult, JsonRequest, JsonResult, LlmProvider, StructuredRequest, StructuredResult } from '../types';
import { AiOutputError, parseJsonText } from './shared';

export { AiOutputError } from './shared';

/** Real OpenAI provider: Responses API with strict structured outputs, and the embeddings API. */
export class OpenAiProvider implements LlmProvider {
  readonly name = 'openai';
  readonly isMock = false;
  private readonly client: OpenAI;

  constructor(apiKey: string) {
    // The SDK retries 429/5xx with backoff; BullMQ retries the whole job on top of that.
    this.client = new OpenAI({ apiKey, maxRetries: 2, timeout: 90_000 });
  }

  async generateStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const content: OpenAI.Responses.ResponseInputContent[] = [{ type: 'input_text', text: req.input }];
    for (const img of req.images ?? []) {
      content.push({ type: 'input_image', image_url: img.url, detail: img.detail ?? 'low' });
    }

    const response = await this.client.responses.parse({
      model: req.model,
      instructions: req.instructions,
      input: [{ role: 'user', content }],
      text: { format: zodTextFormat(req.schema as never, req.schemaName) },
      max_output_tokens: req.maxOutputTokens,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      store: false,
    });

    const usage = {
      inputTokens: response.usage?.input_tokens ?? 0,
      cachedInputTokens: response.usage?.input_tokens_details?.cached_tokens ?? 0,
      outputTokens: response.usage?.output_tokens ?? 0,
    };

    if (response.status === 'incomplete') {
      throw new AiOutputError(`Model output incomplete: ${response.incomplete_details?.reason ?? 'unknown reason'}`);
    }
    const parsed = response.output_parsed as T | null;
    if (parsed === null || parsed === undefined) {
      throw new AiOutputError('Model returned no parsable output (possibly a refusal)');
    }
    // Re-validate with Zod: refinements are not expressible in JSON Schema.
    const data = req.schema.parse(parsed);
    return { data, usage, model: response.model ?? req.model };
  }

  async generateJson(req: JsonRequest): Promise<JsonResult> {
    const content: OpenAI.Responses.ResponseInputContent[] = [{ type: 'input_text', text: req.input }];
    for (const img of req.images ?? []) content.push({ type: 'input_image', image_url: img.url, detail: img.detail ?? 'low' });
    const response = await this.client.responses.create({
      model: req.model,
      instructions: req.instructions,
      input: [{ role: 'user', content }],
      text: { format: { type: 'json_schema', name: req.schemaName, schema: req.jsonSchema, strict: true } },
      max_output_tokens: req.maxOutputTokens,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      store: false,
    });
    const usage = {
      inputTokens: response.usage?.input_tokens ?? 0,
      cachedInputTokens: response.usage?.input_tokens_details?.cached_tokens ?? 0,
      outputTokens: response.usage?.output_tokens ?? 0,
    };
    if (response.status === 'incomplete') {
      throw new AiOutputError(`Model output incomplete: ${response.incomplete_details?.reason ?? 'unknown reason'}`);
    }
    return { data: parseJsonText(response.output_text), usage, model: response.model ?? req.model };
  }

  async embed(texts: string[], model: string, dimensions: number): Promise<EmbeddingResult> {
    const res = await this.client.embeddings.create({ model, input: texts, dimensions, encoding_format: 'float' });
    const vectors = [...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
    return {
      vectors,
      usage: { inputTokens: res.usage.prompt_tokens, cachedInputTokens: 0, outputTokens: 0 },
      model: res.model,
    };
  }
}
