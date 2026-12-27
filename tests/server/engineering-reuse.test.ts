import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { EngineeringContext, EngineeringLine } from '@shared/engineering';
import { getDb } from '../../server/db';
import { prepareResearch, research } from '../../server/engineering/research';

const db = getDb();
beforeEach(async () => {
  await db.execute(sql`truncate core.engineering_evidence_cache`);
});
afterEach(() => vi.unstubAllEnvs());

function part(manufacturer: string, model: string, name: string): EngineeringLine {
  return {
    manufacturer,
    model,
    name,
    id: 'private-' + model,
    productId: 'catalog-' + model,
    sku: model,
    category: '',
    description: 'private dimensions',
    system: '',
    quantity: 1,
    location: 'Private Room',
    optional: false,
    optionGroup: '',
    selected: true,
    manualIds: [],
  };
}
function design(): EngineeringContext {
  return {
    tenantId: 'organization',
    quoteId: 'quote1',
    jobId: null,
    title: 'Private Client',
    version: 1,
    opportunityId: 'opp',
    lines: [part('Sony', 'TV123', 'TV'), part('Chief', 'M10', 'TV wall mount'), part('Yale', 'Y1', 'Deadbolt')],
    sources: [],
    warnings: [],
  };
}

const url = 'https://docs.control4.com/support/manual.pdf';
function fake() {
  const requests: { parts?: { model: string }[] }[] = [];
  const onUsage = vi.fn(async (_delta: object) => {});
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    const payload = JSON.parse(String(init!.body));
    expect(payload).toMatchObject({ store:false, prompt_cache_options:{ mode:'explicit' } });
    const input = JSON.parse(payload.input);
    requests.push(input);
    const calls = input.parts ? [{ type: 'web_search_call', status: 'completed', action: { sources: [{ url }] } }] : [];
    const answer = input.parts
      ? {
          findings: input.parts.map(({ model }: { model: string }, i: number) => ({
            part: i,
            url,
            title: 'Manual for ' + model,
            excerpt: model + ' requires alignment',
            result: 'needs_test',
            detail: 'Check the hardware.',
            nextStep: 'Measure the available clearance.',
            alternatives: [],
          })),
        }
      : { items: [] };
    return Response.json({
      status: 'completed',
      usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 50 }, output_tokens: 20 },
      output: [...calls, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }],
    });
  };
  const run = async (ctx: EngineeringContext, force = false) => {
    const plan = await prepareResearch(db, ctx, force);
    const result = await research(ctx, { plan, apiKey: 'fake', signal: AbortSignal.timeout(5000), fetch, onUsage });
    return { plan, result };
  };
  return { run, requests, onUsage };
}

it('reuses fresh public evidence across designs while preserving current local requirements, links and original dates', async () => {
  const { run, requests, onUsage } = fake();
  const ctx = design();
  const first = await run(ctx);
  expect(first.plan.needsRequest).toBe(true);
  const records = await db.execute(sql`select * from core.engineering_evidence_cache`);
  expect(records.rows).toHaveLength(2);
  expect(JSON.stringify(records.rows)).not.toMatch(/private|quote1|catalog-/i);
  await db.execute(sql`update core.engineering_evidence_cache set checked_at = now() - interval '15 days'`);
  const other = design();
  other.quoteId = 'quote2';
  other.lines.forEach((l) => {
    l.location = 'Other room';
    l.id = 'other-' + l.id;
  });
  const hit = await run(other);
  expect(hit.plan).toMatchObject({ needsRequest: false, reused: 3 });
  expect(hit.result).toMatchObject({ inputTokens: 0, outputTokens: 0, searches: 0 });
  expect(requests).toHaveLength(1);
  expect(onUsage).toHaveBeenCalledTimes(1);
  const cited = hit.result.findings.filter((f) => f.evidence.some((e) => e.url));
  expect(cited).toHaveLength(3);
  for (const f of cited) {
    expect(f.status).toBe('testing_required');
    expect(f.lineIds[0]).toMatch(/^other-/);
    expect(Date.parse(f.evidence[0].checkedAt)).toBeLessThan(Date.now() - 14 * 86400_000);
  }
  expect(hit.result.findings.some((f) => f.title === 'Hardware and clearance')).toBe(true);
  expect((await run(ctx, true)).plan.reused).toBe(0);
  expect(requests).toHaveLength(2);
});

it('refreshes a changed mount with the matching display but omits an unrelated lock, keeping private analysis separate', async () => {
  const { run, requests, onUsage } = fake();
  const ctx = design();
  await run(ctx);
  ctx.sources.push({ kind: 'designer', id: 'notes', title: 'Intent', text: 'Private door constraints.' });
  expect((await run(ctx)).plan).toMatchObject({ needsRequest: true, reused: 3 });
  expect(requests[1].parts).toBeUndefined();
  ctx.lines[1].model = 'M11';
  const update = await run(ctx);
  expect(update.plan.reused).toBe(1);
  expect(requests[3].parts?.map((p) => p.model).sort()).toEqual(['M11', 'TV123']);
  expect(JSON.stringify(requests[3])).not.toMatch(/private|quote|Y1/i);
  expect(onUsage.mock.calls.slice(-2)).toEqual(
    [0, 1].map((searches) => [{ inputTokens: 100, cachedTokens: 50, outputTokens: 20, searches }]),
  );
  expect(update.result.findings.find((f) => f.title === 'Manual for Y1')).toBeDefined();
});

it('invalidates audio dependencies across rooms, expired or damaged entries and other environments and tenants', async () => {
  const { run } = fake();
  const ctx = design();
  ctx.lines = [
    part('Episode', 'EA-300-LYNK', 'Episode Lynk'),
    { ...part('Episode', 'AMP1', 'Amplifier'), location: 'Loft' },
  ];
  await run(ctx);
  const hits = async () => (await prepareResearch(db, ctx, false)).reused;
  expect(await hits()).toBe(2);
  ctx.lines[1].quantity++;
  expect(await hits()).toBe(0);
  ctx.lines[1].quantity--;
  ctx.tenantId = 'other';
  expect(await hits()).toBe(0);
  ctx.tenantId = 'organization';
  vi.stubEnv('VERCEL_ENV', 'isolated');
  expect(await hits()).toBe(0);
  vi.unstubAllEnvs();
  await db.execute(sql`update core.engineering_evidence_cache set checked_at = now() - interval '31 days'`);
  expect(await hits()).toBe(0);
  await db.execute(sql`update core.engineering_evidence_cache set checked_at = now(), evidence='{}'::jsonb`);
  expect(await hits()).toBe(0);
});

it('captures usage before rejecting an incomplete response and never caches unvalidated evidence', async () => {
  const ctx = design();
  const onUsage = vi.fn(async () => {});
  const plan = await prepareResearch(db, ctx, false);
  await expect(
    research(ctx, {
      plan,
      apiKey: 'fake',
      signal: AbortSignal.timeout(5000),
      onUsage,
      fetch: async () =>
        Response.json({
          status: 'incomplete',
          usage: { input_tokens: 321, output_tokens: 45 },
          output: [{ type: 'web_search_call' }],
        }),
    }),
  ).rejects.toThrow(/complete/);
  expect(onUsage).toHaveBeenCalledWith({ inputTokens: 321, cachedTokens: 0, outputTokens: 45, searches: 1 });
  expect((await prepareResearch(db, ctx, false)).reused).toBe(0);
});

it('uses one web query for identical room configurations and attaches both sets of current line IDs', async () => {
  const { run, requests } = fake();
  const ctx = design();
  ctx.lines.push(...ctx.lines.slice(0, 2).map((l) => ({ ...l, id: 'other-' + l.id, location: 'Other room' })));
  const first = await run(ctx);
  expect(requests[0].parts).toHaveLength(3);
  expect(first.result.findings.filter((f) => f.evidence.some((e) => e.url))).toHaveLength(5);
  expect((await run(ctx)).plan.reused).toBe(5);
});

it('trims very long web batches before the payload limit and never reuses a partial group', async () => {
  const ctx = design();
  ctx.lines = Array.from({ length: 20 }, (_, i) => part('Episode', 'EA-300-LYNK-' + i, 'Episode Lynk'));
  const plan = await prepareResearch(db, ctx, false);
  const result = await research(ctx, {
    plan,
    apiKey: 'fake',
    signal: AbortSignal.timeout(5000),
    fetch: async (_url, init) => {
      expect(Buffer.byteLength(String(init!.body))).toBeLessThanOrEqual(8000);
      return Response.json({
        status: 'completed',
        usage: { input_tokens: 500, output_tokens: 1 },
        output: [
          { type: 'web_search_call', status: 'completed', action: { sources: [{ url }] } },
          { type: 'message', content: [{ type: 'output_text', text: '{"findings":[]}' }] },
        ],
      });
    },
  });
  expect(result.warnings).toContainEqual(expect.stringContaining('Search limits restricted'));
  expect((await prepareResearch(db, ctx, false)).reused).toBe(0);
});
