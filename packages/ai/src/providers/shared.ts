import { zodTextFormat } from 'openai/helpers/zod';
import type { ZodType } from 'zod';
import type { TokenUsage } from '../types';

export class AiOutputError extends Error {
  /** `billed`: what the failed call used. It costs money too, so it is recorded like any other. */
  constructor(
    message: string,
    readonly billed?: { model: string; usage: TokenUsage },
  ) {
    super(message);
    this.name = 'AiOutputError';
  }
}

/** A provider is routed to but its API key is not set. */
export class ProviderNotConfiguredError extends Error {
  constructor(provider: string, envVar: string) {
    super(`Model provider "${provider}" is selected in settings (ai.modelRouting) but ${envVar} is not set`);
    this.name = 'ProviderNotConfiguredError';
  }
}

/**
 * Strict JSON Schema for a Zod schema: every property required, no extra properties,
 * optional fields expressed as nullable. The same conversion the OpenAI adapter uses,
 * so every provider receives an identical schema.
 */
export function strictJsonSchema(schema: ZodType<unknown>, name: string): Record<string, unknown> {
  return zodTextFormat(schema as never, name).schema as Record<string, unknown>;
}

/** Parse a model's JSON text output, with a readable error. */
export function parseJsonText(text: string | undefined | null): unknown {
  if (!text) throw new AiOutputError('Model returned no output');
  try {
    return JSON.parse(text);
  } catch {
    throw new AiOutputError('Model output was not valid JSON');
  }
}

/** Split a data: URL into its MIME type and base64 payload. */
export function parseDataUrl(url: string): { mimeType: string; data: string } | null {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  return m ? { mimeType: m[1]!, data: m[2]! } : null;
}
