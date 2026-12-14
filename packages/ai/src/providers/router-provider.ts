import type { EmbeddingResult, JsonRequest, JsonResult, LlmProvider, StructuredRequest, StructuredResult } from '../types';
import { ProviderNotConfiguredError } from './shared';

export type ProviderName = 'openai' | 'anthropic' | 'gemini';
export const PROVIDER_NAMES: readonly ProviderName[] = ['openai', 'anthropic', 'gemini'];
const KEY_ENV: Record<ProviderName, string> = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY' };

/**
 * Model references in settings are "provider:model", e.g. "anthropic:claude-sonnet-5-5" or
 * "gemini:<model>". A bare name means OpenAI, so settings saved before multi-provider
 * support keep working unchanged.
 */
export function parseModelRef(ref: string): { provider: ProviderName; model: string } {
  const i = ref.indexOf(':');
  if (i > 0) {
    const p = ref.slice(0, i) as ProviderName;
    if (PROVIDER_NAMES.includes(p)) return { provider: p, model: ref.slice(i + 1) };
  }
  return { provider: 'openai', model: ref };
}

/** Sends each call to the provider named in its model reference. */
export class RouterProvider implements LlmProvider {
  readonly name = 'router';
  readonly isMock = false;

  constructor(private readonly providers: Partial<Record<ProviderName, LlmProvider>>) {}

  /** Providers that have an API key configured. */
  get configured(): ProviderName[] {
    return PROVIDER_NAMES.filter((p) => this.providers[p]);
  }

  private pick(ref: string): { provider: LlmProvider; model: string } {
    const { provider, model } = parseModelRef(ref);
    const impl = this.providers[provider];
    if (!impl) throw new ProviderNotConfiguredError(provider, KEY_ENV[provider]);
    return { provider: impl, model };
  }

  async generateStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const { provider, model } = this.pick(req.model);
    return provider.generateStructured({ ...req, model });
  }

  async generateJson(req: JsonRequest): Promise<JsonResult> {
    const { provider, model } = this.pick(req.model);
    return provider.generateJson({ ...req, model });
  }

  async embed(texts: string[], ref: string, dimensions: number): Promise<EmbeddingResult> {
    const { provider, model } = this.pick(ref);
    return provider.embed(texts, model, dimensions);
  }
}
