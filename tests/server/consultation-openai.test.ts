import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../../server/db';
import { draftWithOpenAI } from '../../server/proposals/consultations/openai-draft';

vi.mock('../../server/rules/store', () => ({ getBusinessRule: async () => DEFAULT_BUSINESS_RULES.proposalPricing }));

const product = {
  id: 'p1', name: 'U7 Pro', model: 'U7-Pro', sku: 'U7-Pro', manufacturer: 'UniFi', category: 'Networking',
  priceCents: 87000, costCents: 21900, taxable: true, labor: 1.1, image: 'https://private.test/', unit: 'ea',
  supplier: 'Vendor', pricingStatus: 'verified', active: true, discontinued: false, description: 'internal notes',
};
const quote = 'We need two UniFi U7 Pros in the kitchen.';
const item = { productId: 'p1', quantity: 2, room: 'Kitchen', quote };
const answer = { items: [item], assumptions: [] as string[], questions: [] as string[] };
const consultation = {
  source: 'plaud' as const, title: '[Sales] Site name', segments: [],
  transcript: quote + ' Budget is $3000. Rates are 500 dollars. Internal: private details.',
  summary: 'internal summary', operatorNotes: 'private guidance', audioUrl: 'https://private.test/audio',
};

function fixture(output: unknown = answer, first = [product], second = first) {
  const execute = vi.fn().mockResolvedValueOnce({ rows: first }).mockResolvedValueOnce({ rows: second });
  const fetch = vi.fn(async (_url: string, _req?: RequestInit) => Response.json({
    status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(output) }] }],
    usage: { input_tokens: 123, output_tokens: 45 },
  }));
  return {
    db: { execute } as unknown as Db, fetch, consultation, apiKey: 'fake',
    timeoutMs: 30000, rulesText: 'Use the named rooms only. Dealer markup is 40%.', model: 'gpt-6.3-astra',
  };
}

describe('Sales transcript drafting with OpenAI', () => {
  it('sends only necessary nonfinancial fields, grounds room and quantity, prices locally and separates evidence', async () => {
    const opts = fixture();
    const result = await draftWithOpenAI(opts);
    expect(result).toMatchObject({ model: 'gpt-6.3-astra', inputTokens: 123, outputTokens: 45, evidence: [{ lineKey: 'L1', quote }] });
    expect(result.plan.lines).toMatchObject([{ room: 'Kitchen', quantity: 2, priceCents: 30660, note: '', productId: 'p1' }]);
    expect(result.plan.scope).toContain('Kitchen');
    expect(JSON.stringify(result.plan)).not.toContain(quote);
    expect(opts.fetch).toHaveBeenCalledTimes(1);
    const [url, req] = opts.fetch.mock.calls[0]!;
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(req?.redirect).toBe('error');
    const body = JSON.parse(String(req?.body));
    expect(body).toMatchObject({ model: 'gpt-6.3-astra', reasoning: { effort: 'medium' }, store: false, text: { format: { strict: true, type: 'json_schema' } } });
    expect(body.tools).toBeUndefined();
    expect(body.instructions).toContain('Use the named rooms only');
    expect(String(req?.body)).not.toMatch(/21900|87000|30660|private|3000|Vendor|500 dollars|internal summary|Site name|internal notes|40%/);
    expect(JSON.parse(body.input).products).toEqual([{ id: 'p1', name: 'U7 Pro', manufacturer: 'UniFi', model: 'U7-Pro', sku: 'U7-Pro', category: 'Networking' }]);
  });

  it('preserves late evidence after a long walkthrough', async () => {
    const opts = fixture();
    const transcript = 'Walkthrough. '.repeat(6500) + quote;
    await draftWithOpenAI({ ...opts, consultation: { ...consultation, transcript } });
    const body = JSON.parse(String(opts.fetch.mock.calls[0][1]?.body));
    expect(JSON.parse(body.input).transcript.at(-1)).toBe(quote);
    expect(opts.fetch).toHaveBeenCalledOnce();
  });

  it('withholds invented, ambiguous, uncited and repeated lines', async () => {
    for (const items of [
      [item, item], [{ ...item, room: 'Basement' }], [{ ...item, productId: 'p2' }],
      [{ ...item, quantity: 3 }], [{ ...item, quantity: null }], [{ ...item, quote: 'Two UniFi U7 Pros in the Kitchen' }],
    ]) {
      const { plan, evidence } = await draftWithOpenAI(fixture({ ...answer, items }));
      expect(plan.lines).toEqual([]);
      expect(plan.finished).toBe(false);
      expect(plan.openQuestions.length).toBeGreaterThan(0);
      expect(evidence).toEqual([]);
    }
  });

  it('holds a partial citation that omits negation, cuts off a digit or matches two catalog variants', async () => {
    for (const transcript of ['Do not add 2 UniFi U7 Pros in the kitchen.', 'Add 12 UniFi U7 Pros in the kitchen.']) {
      const opts = fixture({ ...answer, items: [{ ...item, quote: '2 UniFi U7 Pros in the kitchen.' }] });
      const { plan } = await draftWithOpenAI({ ...opts, consultation: { ...consultation, transcript } });
      expect(plan.lines).toEqual([]);
    }
    const opts = fixture(answer, [product, { ...product, id: 'p2', sku: 'U7-Pro-Black' }]);
    expect((await draftWithOpenAI(opts)).plan.lines).toEqual([]);
  });

  it('rejects stale products, missing prices and samples at both selection and completion', async () => {
    for (const rows of [[], [{ ...product, active: false }], [{ ...product, discontinued: true }], [{ ...product, pricingStatus: 'sample' }], [{ ...product, priceCents: 0 }]]) {
      expect((await draftWithOpenAI(fixture(answer, [product], rows))).plan.lines).toEqual([]);
      expect((await draftWithOpenAI(fixture(answer, rows, [product]))).plan.lines).toEqual([]);
    }
  });

  it('moves assumptions into review instead of adding them to scope', async () => {
    const { plan } = await draftWithOpenAI(fixture({ ...answer, questions: ['Which cable?'], assumptions: ['Existing conduit'] }));
    expect(plan.finished).toBe(false);
    expect(plan.assumptions).toEqual([]);
    expect(plan.openQuestions).toEqual(['Which cable?', 'Confirm assumption: Existing conduit']);
  });

  it('refuses untagged webhook recordings, oversized request payloads and invalid responses without retries', async () => {
    const opts = fixture();
    await expect(draftWithOpenAI({ ...opts, consultation: { ...consultation, title: 'Personal' } })).rejects.toMatchObject({ retryable: false });
    await expect(draftWithOpenAI({ ...opts, consultation: { ...consultation, transcript: 'Walkthrough. '.repeat(10000) } }))
      .rejects.toMatchObject({ retryable: false, message: expect.stringContaining('exceeds the single-pass budget') });
    expect(opts.fetch).not.toHaveBeenCalled();
    await expect(draftWithOpenAI(fixture({ ...answer, price: 35 }))).rejects.toMatchObject({ retryable: false });
    await expect(draftWithOpenAI({ ...opts, fetch: async () => new Response('private provider error', { status: 429 }) }))
      .rejects.toMatchObject({ retryable: true, message: 'OpenAI draft request failed (HTTP 429).' });
  });
});
