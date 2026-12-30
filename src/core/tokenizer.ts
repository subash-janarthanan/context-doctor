/**
 * Token estimation.
 *
 * This is a deliberately simple heuristic (~4 characters per token), which is a
 * commonly used rule of thumb for English text and code. Real counts differ by
 * model/tokenizer, so every number in the UI is labelled an *estimate*.
 *
 * To get closer to a specific model, replace this function with a real tokenizer
 * (e.g. a BPE library) — everything else only depends on this signature.
 */
export function estimateTokens(text: string): number {
  if (!text) {
    return 0;
  }
  return Math.ceil(text.length / 4);
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1)}M`;
  }
  if (n >= 1_000) {
    return `${(n / 1_000).toFixed(1)}k`;
  }
  return String(n);
}
