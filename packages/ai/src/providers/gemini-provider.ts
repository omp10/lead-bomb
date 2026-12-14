import { estimateTokens } from '../tokens';
import type { EmbeddingResult, JsonRequest, JsonResult, LlmProvider, StructuredRequest, StructuredResult } from '../types';
import { AiOutputError, parseDataUrl, parseJsonText, strictJsonSchema } from './shared';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

interface GenerateResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; cachedContentTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  modelVersion?: string;
}

/**
 * Google Gemini API (REST, structured JSON output). Model ids are the names from Google's
 * model list, e.g. "gemini:<model-name>" in settings. Images must be data: URLs.
 */
export class GeminiProvider implements LlmProvider {
  readonly name = 'gemini';
  readonly isMock = false;

  constructor(private readonly apiKey: string) {}

  async generateStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const res = await this.generateJson({ ...req, jsonSchema: strictJsonSchema(req.schema, req.schemaName) });
    return { data: req.schema.parse(res.data), usage: res.usage, model: res.model };
  }

  async generateJson(req: JsonRequest): Promise<JsonResult> {
    const parts: Record<string, unknown>[] = [];
    for (const img of req.images ?? []) {
      const d = parseDataUrl(img.url);
      if (!d) throw new AiOutputError('Gemini adapter accepts only data: URL images');
      parts.push({ inlineData: { mimeType: d.mimeType, data: d.data } });
    }
    parts.push({ text: req.input });

    const body = {
      systemInstruction: { parts: [{ text: req.instructions }] },
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: req.jsonSchema,
        maxOutputTokens: req.maxOutputTokens,
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      },
    };
    const json = await this.post<GenerateResponse>(`models/${encodeURIComponent(req.model)}:generateContent`, body);

    const m = json.usageMetadata ?? {};
    const usage = {
      inputTokens: m.promptTokenCount ?? 0,
      cachedInputTokens: m.cachedContentTokenCount ?? 0,
      // Thinking tokens are billed as output.
      outputTokens: (m.candidatesTokenCount ?? 0) + (m.thoughtsTokenCount ?? 0),
    };
    if (json.promptFeedback?.blockReason) throw new AiOutputError(`Request blocked: ${json.promptFeedback.blockReason}`);
    const cand = json.candidates?.[0];
    if (cand?.finishReason && cand.finishReason !== 'STOP') throw new AiOutputError(`Model output incomplete: ${cand.finishReason}`);
    const text = cand?.content?.parts?.map((p) => p.text ?? '').join('');
    return { data: parseJsonText(text), usage, model: `gemini:${req.model}` };
  }

  async embed(texts: string[], model: string, dimensions: number): Promise<EmbeddingResult> {
    const json = await this.post<{ embeddings?: { values: number[] }[] }>(`models/${encodeURIComponent(model)}:batchEmbedContents`, {
      requests: texts.map((t) => ({ model: `models/${model}`, content: { parts: [{ text: t }] }, outputDimensionality: dimensions })),
    });
    const vectors = (json.embeddings ?? []).map((e) => e.values);
    if (vectors.length !== texts.length) throw new AiOutputError('Embedding count does not match input count');
    // The batch endpoint reports no token usage: estimate it so costs are still tracked.
    const inputTokens = texts.reduce((s, t) => s + estimateTokens(t), 0);
    return { vectors, usage: { inputTokens, cachedInputTokens: 0, outputTokens: 0 }, model: `gemini:${model}` };
  }

  private async post<R>(path: string, body: unknown): Promise<R> {
    let lastError: Error | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(`${BASE}/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      });
      if (res.ok) return (await res.json()) as R;
      const detail = (await res.text()).slice(0, 300);
      lastError = new Error(`Gemini API ${res.status}: ${detail}`);
      if (res.status !== 429 && res.status < 500) break; // only rate limits and server errors are worth retrying
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
    throw lastError!;
  }
}
