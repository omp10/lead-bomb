import type { SettingValue } from '@appzeto/shared';
import type { TokenUsage } from './types';

type Pricing = SettingValue<'ai.modelPricing'>;

export class UnknownModelPriceError extends Error {
  constructor(model: string) {
    super(`No price configured for model "${model}" (settings → ai.modelPricing). Refusing to run an unpriced model.`);
    this.name = 'UnknownModelPriceError';
  }
}

/** Find a model's price; dated snapshots (e.g. gpt-6-luna-2026-10-01) fall back to their base name. */
export function priceFor(model: string, pricing: Pricing) {
  if (pricing[model]) return pricing[model];
  const base = Object.keys(pricing)
    .filter((k) => model.startsWith(`${k}-`))
    .sort((a, b) => b.length - a.length)[0];
  return base ? pricing[base] : undefined;
}

/** USD cost of a call from reported usage. Prices are per 1M tokens. */
export function costUsd(model: string, usage: TokenUsage, pricing: Pricing): number {
  if (model.startsWith('mock-')) return 0;
  const p = priceFor(model, pricing);
  if (!p) throw new UnknownModelPriceError(model);
  const uncached = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
  return (uncached * p.input + usage.cachedInputTokens * p.cachedInput + usage.outputTokens * p.output) / 1_000_000;
}

/** Worst-case cost before a call: all input uncached, full output budget used. */
export function worstCaseCostUsd(model: string, inputTokens: number, maxOutputTokens: number, pricing: Pricing): number {
  return costUsd(model, { inputTokens, cachedInputTokens: 0, outputTokens: maxOutputTokens }, pricing);
}
