import Anthropic from '@anthropic-ai/sdk';
import { betaJSONSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import type { EmbeddingResult, JsonRequest, JsonResult, LlmProvider, StructuredRequest, StructuredResult } from '../types';
import { AiOutputError, strictJsonSchema } from './shared';

/** Models that support server-side refusal fallbacks (`fallbacks: "default"`). */
const FALLBACK_MODELS = /^claude-(sonnet-5-5|opus-5-5|opus-5$|fable-5)/;

/**
 * Anthropic Messages API with structured outputs. The system prompt is cached (it is the
 * stable part of every call: agent instructions), the per-call input is not.
 *
 * Notes on current Claude models:
 * - Sampling parameters (temperature) are rejected, so `temperature` is ignored.
 * - Thinking is adaptive and counts toward max_tokens; effort is set to "low" because every
 *   call here is a bounded extraction or drafting step with its own output budget.
 * - On models that support it, a safety-classifier refusal is retried server-side on a
 *   fallback model; the response then names the model that served it.
 */
export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic';
  readonly isMock = false;
  private readonly client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey, maxRetries: 2, timeout: 120_000 });
  }

  async generateStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const res = await this.generateJson({ ...req, jsonSchema: strictJsonSchema(req.schema, req.schemaName) });
    const parsed = req.schema.safeParse(res.data);
    if (!parsed.success) throw new AiOutputError(`Model output did not match the schema: ${parsed.error.message.slice(0, 300)}`, { model: res.model, usage: res.usage });
    return { data: parsed.data, usage: res.usage, model: res.model };
  }

  async generateJson(req: JsonRequest): Promise<JsonResult> {
    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    for (const img of req.images ?? []) {
      const m = /^data:(image\/(?:png|jpeg|gif|webp));base64,(.*)$/s.exec(img.url);
      content.push(
        m
          ? { type: 'image', source: { type: 'base64', media_type: m[1] as 'image/png', data: m[2]! } }
          : { type: 'image', source: { type: 'url', url: img.url } },
      );
    }
    content.push({ type: 'text', text: req.input });

    const fallback = FALLBACK_MODELS.test(req.model);
    const response = await this.client.beta.messages.create({
      model: req.model,
      max_tokens: req.maxOutputTokens,
      system: [{ type: 'text', text: req.instructions, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content }],
      output_config: { effort: 'low', format: betaJSONSchemaOutputFormat(req.jsonSchema as never) },
      ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    });

    const u = response.usage;
    const cacheRead = u.cache_read_input_tokens ?? 0;
    const usage = {
      inputTokens: u.input_tokens + cacheRead + (u.cache_creation_input_tokens ?? 0),
      cachedInputTokens: cacheRead,
      outputTokens: u.output_tokens,
    };
    const model = `anthropic:${response.model}`;
    if (response.stop_reason === 'refusal') throw new AiOutputError(`Model declined the request (${response.stop_details?.category ?? 'no category'})`, { model, usage });
    if (response.stop_reason === 'max_tokens') throw new AiOutputError('Model output incomplete: max_tokens', { model, usage });
    const text = response.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    try {
      return { data: JSON.parse(text), usage, model };
    } catch {
      throw new AiOutputError('Model returned no valid JSON', { model, usage });
    }
  }

  async embed(): Promise<EmbeddingResult> {
    throw new Error('Anthropic has no embedding model. Route ai.modelRouting.embedding to openai: or gemini:');
  }
}
