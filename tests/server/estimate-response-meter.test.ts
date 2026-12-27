import { expect, it } from 'vitest';
import { responseUsage } from '../../server/engineering/response-meter';
import { micros } from '../../server/engineering/usage';

const receipt = (details?: unknown, input = 12000) => ({
  input_tokens: input, output_tokens: 400, input_tokens_details: details,
});

it.each([
  [undefined, 12000 * 8],
  [null, 12000 * 8],
  [{ cached_tokens: 4000 }, 8000 * 8 + 4000 * 0.4],
  [{ cache_write_tokens: 12000 }, 12000 * 10],
  [{ cached_tokens: 4000, cache_write_tokens: 7000,
    cache_write_tokens_details: { ttl_30m_tokens: 3000, ttl_12h_tokens: 4000 } },
    1000 * 8 + 4000 * 0.4 + 3000 * 10 + 4000 * 20],
  [{ cache_write_tokens_details: { ttl_30m_tokens: 100, ttl_12h_tokens: 300 } },
    11600 * 8 + 100 * 10 + 300 * 20],
] as const)('prices input exactly once with receipt detail %j', (data, expected) => {
  const usage = responseUsage.parse(receipt(data));
  expect(micros({ ...usage, searches: 1 })).toBe(expected + 400 * 40 + 10000);
});

it('uses the entire per-call input to choose the tier, including cached and newly written tokens', () => {
  const counts = { cached_tokens: 1000, cache_write_tokens: 3000,
    cache_write_tokens_details: { ttl_30m_tokens: 1000, ttl_12h_tokens: 2000 } };
  const total = (n: number) => micros({ ...responseUsage.parse(receipt(counts, n)), searches: 0 });
  expect(total(272000)).toBe(268000 * 8 + 1000 * 0.4 + 1000 * 10 + 2000 * 20 + 400 * 40);
  expect(total(272001)).toBe(268001 * 16 + 1000 * 0.8 + 1000 * 20 + 2000 * 40 + 400 * 60);
});

it.each([
  { cached_tokens: -1 }, { cache_write_tokens: 0.5 }, { cached_tokens: 12001 },
  { cache_write_tokens: 8000, cached_tokens: 4001 },
  { cache_write_tokens: 43, cache_write_tokens_details: { ttl_30m_tokens: 42, ttl_12h_tokens: 0 } },
])('rejects contradictory usage instead of counting tokens twice %j', (counts) => {
  expect(responseUsage.safeParse(receipt(counts)).success).toBe(false);
});
