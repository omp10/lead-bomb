/**
 * Cheap token estimate (~4 characters per token for English, fewer for other scripts).
 * Used only for budgeting and chunk sizing; billing uses the provider's reported usage.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Non-Latin scripts tokenize denser; count those characters more heavily.
  const nonLatin = text.match(/[^\u0000-ɏ\s]/gu)?.length ?? 0;
  return Math.ceil((text.length - nonLatin) / 4 + nonLatin / 1.5);
}
