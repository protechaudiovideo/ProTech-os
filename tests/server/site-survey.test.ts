import { describe, expect, it, vi } from 'vitest';
import { surveySite } from '../../server/proposals/consultations/site-survey';

const zillow = 'https://www.zillow.com/homedetails/123-Sample-St-Example-PA-19103/545_zpid/';
const redfin = 'https://www.redfin.com/PA/Example/123-Sample-St-19103/home/56789';
const match = {
  name: 'Private Customer',
  customerId: 'private-id',
  reason: 'private reason',
  site: '123 Sample Street, Example, PA 19103-1234, USA',
};
const fact = { url: zillow, livingSqft: 2400, areaExcerpt: 'Interior area 2,400 sqft', photos: true };
function response(data: unknown = fact, url = zillow, status = 'completed') {
  return Response.json({
    status,
    usage: { input_tokens: 150, output_tokens: 50, input_tokens_details: { cached_tokens: 20 } },
    output: [
      { type: 'web_search_call', status: 'completed', action: { type: 'search', sources: [{ url }] } },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(data) }] },
    ],
  });
}
function options() {
  return {
    transcript: 'Retrofit the existing house, private consultation. Pull new cables.',
    match,
    wiring: true,
    apiKey: 'test-key',
    deadline: Date.now() + 60000,
    allowLookup: true,
    fetch: vi.fn(async (_url: string, _init?: RequestInit) => response()),
    onUsage: vi.fn(async () => {}),
  };
}

describe('property context for prewire', () => {
  it('only sends a normalized address and records usage for one allowed-domain search', async () => {
    const opts = options();
    const survey = await surveySite(opts);
    expect(survey).toMatchObject({ source: zillow, sqft: 2400, photos: true, question: null });
    expect(survey.note).toContain('Provisional');
    expect(opts.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = opts.fetch.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(init?.redirect).toBe('error');
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      store: false,
      prompt_cache_options: { mode: 'explicit' },
      max_tool_calls: 1,
      tools: [{ type: 'web_search', filters: { allowed_domains: ['zillow.com', 'redfin.com'] } }],
    });
    expect(JSON.parse(body.input)).toEqual({ street: '123 Sample Street', city: 'Example', state: 'PA', zip: '19103' });
    expect(init?.body).not.toMatch(/private|customerId|19103-1234|test-key/i);
    expect(opts.onUsage).toHaveBeenCalledWith({ inputTokens: 150, outputTokens: 50, cachedTokens: 20, searches: 1 });
  });

  it('allows exact Redfin addresses but discards tracking parameters and raw snippets', async () => {
    const opts = options();
    opts.fetch.mockResolvedValue(response({ ...fact, url: redfin, photos: false }, redfin + '?tracking=value'));
    const survey = await surveySite({ ...opts, match: { ...match, site: '123 Sample St Example PA 19103' } });
    expect(survey).toMatchObject({ source: redfin, photos: false, sqft: 2400 });
    expect(JSON.stringify(survey)).not.toMatch(/tracking|Interior area/);
  });

  it('requires current scaled plans for new construction even with square footage or verbal plans', async () => {
    const opts = options();
    for (const transcript of [
      'New construction, 2,800 square feet.',
      'Electrical walk-through now that you have the plans and your walls are open.',
      'Building a new home.',
    ]) {
      expect((await surveySite({ ...opts, transcript })).question).toContain('scaled floor plans');
      expect((await surveySite({ ...opts, transcript, hasPlans: true })).question).toBeNull();
    }
    expect(opts.fetch).not.toHaveBeenCalled();
  });

  it('skips search when ineligible or locally resolved', async () => {
    const opts = options();
    for (const patch of [
      { blind: true },
      { allowLookup: false },
      { deadline: Date.now() + 3000 },
      { wiring: false },
      { match: { ...match, customerId: null } },
      { match: { ...match, conflict: true } },
      { transcript: 'Just add cameras.' },
      { transcript: 'Retrofit. Do not search online.' },
      { transcript: 'Retrofit. We have floor plans.' },
      { hasPlans: true },
    ])
      expect((await surveySite({ ...opts, ...patch })).source).toBeNull();
    expect((await surveySite({ ...opts, transcript: 'Existing home is 3,500 square feet.' })).sqft).toBe(3500);
    expect((await surveySite({ ...opts, transcript: 'Existing home on a 9,500 square foot lot.' })).sqft).toBeNull();
    expect(
      (await surveySite({ ...opts, transcript: 'Existing home on a 9,500 square foot lot. Garage is 700 sqft.' })).sqft,
    ).toBeNull();
    expect(opts.fetch).not.toHaveBeenCalled();
  });

  it('does not forward unmatched units, free-form notes or ambiguous calendar locations', async () => {
    const opts = options();
    for (const site of [
      '123 Sample Street, Example, PA',
      '123 Sample Street #2, Example, PA 19103',
      '123 Sample Street, Example, XX 19103',
      '123 Sample St, Example, PA 19103\nCode 6328',
      '123 Sample St call Bob, PA 19103',
      '123 Sample St, Jane Doe, Example, PA 19103',
      'Zoom',
    ]) {
      expect((await surveySite({ ...opts, match: { ...match, site } })).question).toBeTruthy();
    }
    expect(opts.fetch).not.toHaveBeenCalled();
  });

  it('records metered but unusable responses, suppresses unsupported links and never retries', async () => {
    const opts = options();
    const wrong = [
      zillow.replace('123-Sample', '124-Sample'),
      redfin.replace('19103', '19104'),
      zillow.replace('.com/', '.com.evil.test/'),
      zillow.replace('https:', 'http:'),
      'https://www.redfin.com/',
    ];
    const bad = [
      ...wrong.map((url) => response({ ...fact, url }, url)),
      response(fact, redfin),
      response(fact, zillow, 'incomplete'),
      response({ ...fact, areaExcerpt: 'Lot size 2,400 sqft' }),
      response({ ...fact, livingSqft: 2401 }),
      response({ ...fact, private: 'raw' }),
    ];
    for (const res of bad) {
      opts.fetch.mockResolvedValueOnce(res);
      const survey = await surveySite(opts);
      expect(survey).toMatchObject({ source: null, photos: false, sqft: null });
      expect(survey.question).toBeTruthy();
    }
    expect(opts.fetch).toHaveBeenCalledTimes(bad.length);
    expect(opts.onUsage).toHaveBeenCalledTimes(bad.length);
  });

  it('falls back to a targeted request on provider errors, but propagates ledger failures', async () => {
    const opts = options();
    opts.fetch.mockRejectedValueOnce(new Error('Private error'));
    expect((await surveySite(opts)).question).toContain('floor plan');
    opts.onUsage.mockRejectedValueOnce(new Error('failed receipt'));
    await expect(surveySite(opts)).rejects.toThrow('failed receipt');
  });
});
