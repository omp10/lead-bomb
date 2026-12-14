import type { ZodType } from 'zod';

/** Which class of model a call needs. The route→model mapping lives in settings (`ai.modelRouting`). */
export type ModelRoute = 'background' | 'standard' | 'complex';

export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface ImageInput {
  /** data: URL (base64) or https URL */
  url: string;
  detail?: 'low' | 'high' | 'auto';
}

export interface StructuredRequest<T> {
  model: string;
  /** System-level instructions. Never contains untrusted text. */
  instructions: string;
  /** User-level input. Untrusted content must be wrapped with `wrapUntrusted`. */
  input: string;
  images?: ImageInput[];
  schema: ZodType<T>;
  /** Schema name sent to OpenAI (a-z, A-Z, 0-9, _ and -; max 64). */
  schemaName: string;
  maxOutputTokens: number;
  temperature?: number;
}

export interface StructuredResult<T> {
  data: T;
  usage: TokenUsage;
  model: string;
}

export interface EmbeddingResult {
  vectors: number[][];
  usage: TokenUsage;
  model: string;
}

/** A structured call described by plain JSON Schema (used to replay recorded requests). */
export interface JsonRequest extends Omit<StructuredRequest<unknown>, 'schema'> {
  /** Strict JSON Schema (all properties required, no additional properties). */
  jsonSchema: Record<string, unknown>;
}

export interface JsonResult {
  data: unknown;
  usage: TokenUsage;
  model: string;
}

export interface LlmProvider {
  readonly name: string;
  /** True for the development mock: its output is not real AI output. */
  readonly isMock: boolean;
  generateStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>>;
  /** Same call without a Zod schema: returns parsed JSON, not validated beyond the provider's own schema enforcement. */
  generateJson(req: JsonRequest): Promise<JsonResult>;
  embed(texts: string[], model: string, dimensions: number): Promise<EmbeddingResult>;
}
