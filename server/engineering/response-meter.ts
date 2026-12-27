import { z } from 'zod';

// Every estimate has a different walkthrough, product schema and corrections.
// No breakpoints means no cache writes. store:false controls response storage
// independently. https://developers.openai.com/api/docs/guides/prompt-caching
export const oneOffPrompt = { store: false, prompt_cache_options: { mode: 'explicit' } } as const;

const count = z.int().nonnegative();
export const responseUsage = z.object({
  input_tokens: count,
  output_tokens: count,
  input_tokens_details: z.object({
    cached_tokens: count.nullish(),
    cache_write_tokens: count.nullish(),
    cache_write_tokens_details: z.object({ ttl_30m_tokens: count, ttl_12h_tokens: count }).nullish(),
  }).nullish(),
}).transform(({ input_tokens: inputTokens, output_tokens: outputTokens, input_tokens_details: details }, ctx) => {
  const cachedTokens = details?.cached_tokens ?? 0;
  const split = details?.cache_write_tokens_details;
  // Only the default 30-minute lifetime could apply to an unsplit receipt.
  const writes30m = split?.ttl_30m_tokens ?? details?.cache_write_tokens ?? 0;
  const writes12h = split?.ttl_12h_tokens ?? 0;
  const writes = writes30m + writes12h;
  if (cachedTokens + writes > inputTokens ||
      (details?.cache_write_tokens != null && details.cache_write_tokens !== writes)) {
    ctx.addIssue({ code: 'custom', message: 'Inconsistent input token counts.' });
    return z.NEVER;
  }
  return { inputTokens, outputTokens, cachedTokens, ...(writes ? { writes30m, writes12h } : {}) };
});

export type TokenUsage = z.output<typeof responseUsage>;
