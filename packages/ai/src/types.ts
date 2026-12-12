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

export interface LlmProvider {
  readonly name: string;
  /** True for the development mock: its output is not real AI output. */
  readonly isMock: boolean;
  generateStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>>;
  embed(texts: string[], model: string, dimensions: number): Promise<EmbeddingResult>;
}
