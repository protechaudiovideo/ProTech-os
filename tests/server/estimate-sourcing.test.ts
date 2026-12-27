import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isResearchEnabled, researchProduct } from '../../server/openrouter/research';
import { setProposalsContext } from '../../server/proposals';
import { estimateAI, type EstimateOptions } from '../../server/proposals/consultations/estimate-ai';
import { reviseEstimate } from '../../server/proposals/consultations/estimate-revision';
import { os } from '../../server/proposals/os/context';
import { db, resetDb } from './helpers';

vi.mock('../../server/openrouter/research', async original => ({
  ...await original<typeof import('../../server/openrouter/research')>(),
  isResearchEnabled: vi.fn(async () => true), researchProduct: vi.fn(async () => null),
}));
vi.mock('../../server/proposals/consultations/estimate-engineering', () => ({
  designFeedback: () => [],
  reviewEstimate: vi.fn(async () => ({ status: 'local', findings: [], searches: 0, costCents: 0 })),
}));

beforeEach(async () => {
  vi.clearAllMocks();
  await resetDb();
  setProposalsContext(undefined);
  await os();
});
afterEach(() => setProposalsContext(undefined));

function options(transcript: string, searches: unknown[] = []) {
  const answer = {
    title: 'Test', summary: 'Site', scope: 'Equipment', assumptions: [], items: [],
    questions: ['Check the named camera and control devices.'], searches,
  };
  return {
    db, transcript, rulesText: '', apiKey: 'mock', onUsage: vi.fn(), signal: AbortSignal.timeout(30000),
    fetch: vi.fn(async () => Response.json({
      status: 'completed', usage: { input_tokens: 30, output_tokens: 20 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }],
    })),
  } satisfies EstimateOptions;
}

async function run(opts: EstimateOptions, blind = false) {
  const first = await estimateAI(opts);
  return reviseEstimate({ ...opts, blind }, 'run', Date.now() + 80000,
    { ...first, designed: true, specialtyRecovery: true });
}

it('recovers an unambiguous verified local display, preserving its price and evidence without another model call', async () => {
  await db.execute(sql`insert into proposals.products
    (id,tenant_id,name,manufacturer,manufacturer_norm,sku,sku_norm,pricing_status,search_text,price_cents,created_at,updated_at)
    values ('display','protech','77-inch S95H','Samsung','samsung','QN77S95HAFXZA','qn77s95hafxza','verified','samsung 77 display',50000,'now','now')`);
  const evidence = 'Install the 77-inch Samsung S95H in the Den.';
  const opts = options(evidence, [{ query: 'Samsung 77 inch S95H', room: 'Den', quantity: 1, evidence }]);
  const result = await run(opts);
  expect(result.plan.lines).toMatchObject([{ productId: 'display', priceCents: 50000, room: 'Den' }]);
  expect(result.evidence).toEqual([{ lineKey: 'L1', quote: evidence }]);
  expect(result.plan.pendingProducts).toBeUndefined();
  expect(opts.fetch).toHaveBeenCalledOnce();
  expect(researchProduct).not.toHaveBeenCalled();
});

it('retains spoken specialty equipment when all items are missing and the provider returns only questions', async () => {
  const opts = options('Control four, three processor with a Halo remote. We are going to do one of the Theta little mini cameras. ' +
    'Two of those, one for each side of the wall. A turret, unified turret, and black for the outside of the junction box.');
  const result = await run(opts);
  expect(result.plan.pendingProducts).toEqual(expect.arrayContaining([
    expect.objectContaining({ query: 'UniFi AI Theta camera', quantity: 2 }),
    expect.objectContaining({ query: 'Control4 Halo remote' }),
    expect.objectContaining({ query: 'Control4 CORE 3 processor' }),
    expect.objectContaining({ query: 'UniFi black outdoor turret camera' }),
  ]));
  expect(result.plan.lines).toEqual([]);
  expect(result.plan.finished).toBe(false);
  expect(opts.fetch).toHaveBeenCalledOnce();
  expect(vi.mocked(researchProduct).mock.calls.map(([, args]) => args.query)).toEqual([
    'UniFi AI Theta camera', 'UniFi black outdoor turret camera', 'Control4 Halo remote', 'Control4 CORE 3 processor',
  ]);
});

it('rejects variant substitutions and lookalike domains, deduplicates rooms and excludes client words from lookup', async () => {
  const evidence = 'Install two UniFi AI Theta cameras in Gallery and Den.';
  const requests = ['Gallery', 'Den'].map(room => ({ query: 'UniFi Theta camera for Taylor', room, quantity: 1, evidence }));
  const answer = {
    name: 'AI Theta', manufacturer: 'Ubiquiti', sku: 'UVC-AI-Theta', sources: ['https://ui.com.example.com/uvc-ai-theta'],
    priceCents: 12900, description: 'Camera',
  };
  vi.mocked(researchProduct).mockResolvedValueOnce(answer).mockResolvedValueOnce({
    ...answer, sku: 'UVC-AI-Theta-Pro', sources: ['https://store.ui.com/uvc-ai-theta-pro'],
  });
  for (let i = 0; i < 2; i++) {
    const result = await run(options(evidence, requests));
    expect(result.plan.pendingProducts).toHaveLength(2);
    expect(result.plan.pendingProducts?.every(p => !p.productId && !p.referencePriceCents && !p.sourceUrl)).toBe(true);
  }
  expect(vi.mocked(researchProduct).mock.calls.map(([, args]) => args.query)).toEqual([
    'UniFi AI Theta camera', 'UniFi AI Theta camera',
  ]);
  const { rows } = await db.execute(sql`select id from proposals.products where sku ilike 'UVC-AI-Theta%'`);
  expect(rows).toHaveLength(0);
});

it('skips new lookup and staging on blind runs, exclusions and prewire-only recordings', async () => {
  const evidence = 'Install a UniFi AI Theta camera.';
  const pending = [{ query: 'UniFi AI Theta camera', room: null, quantity: 1, evidence }];
  await run(options(evidence, pending), true);
  await run(options('Prewire only. ' + evidence, pending));
  await run(options('The owner will supply the Theta camera. Do not add a Halo remote.'));
  expect(researchProduct).not.toHaveBeenCalled();
  vi.mocked(isResearchEnabled).mockResolvedValueOnce(false);
  await expect(estimateAI(options(evidence, pending))).rejects.toThrow('No matching active, priced products');
});

it('stages only the standard Halo model from its official family data sheet', async () => {
  const remote = { manufacturer: 'Control4', name: 'Halo Remote', sku: 'C4-HALO-BL', description: 'Keypad remote',
    priceCents: null, sources: ['https://www.control4.com/docs/product/halo-remote/data-sheet/english/latest/'] };
  const request = () => run(options('Install a Control4 Halo remote.'));
  vi.mocked(researchProduct).mockResolvedValueOnce({
    ...remote, sources: [remote.sources[0].replace('halo-remote', 'halo-touch-remote')],
  }).mockResolvedValueOnce(remote);
  expect((await request()).plan.pendingProducts?.[0].productId).toBeUndefined();
  const { plan } = await request();
  expect(plan.pendingProducts).toMatchObject([{ sku: 'C4-HALO-BL', status: 'needs_price', sourceUrl: remote.sources[0] }]);
  expect(plan.lines).toEqual([]);
});

it.each(['UniFi AI Theta camera','UniFi black turret camera','Control4 Halo remote','Control4 CORE 3 processor'])
('does not reopen a separate package during unpriced research · %s', async product => {
  const source = 'For the patio package, supply one ' + product + ' in the pavilion.';
  const result = await run(options([source,'Give me a separate quote for the patio package.'].join('\n')));
  expect(researchProduct).not.toHaveBeenCalled();
  expect(result.plan.pendingProducts).toBeUndefined();
});

it('retains independently requested research when the final mention is an option',async()=>{
  const main = 'Supply a Control4 Halo remote in the den.';
  const later = 'For the media package, order one Control4 Halo remote in the loft.';
  const opts = options([main,later,'Price the media package separately.'].join('\n'));
  const result = await run(opts);
  expect(researchProduct).toHaveBeenCalledOnce();
  expect(result.plan.pendingProducts).toMatchObject([{evidence:main}]);
});

it.each(['Cancel it.', 'Never mind.', 'I already own it.', 'Only if the price comes down.'])
('skips external research after a direct reversal while keeping the local request visible · %s',async reply => {
  const evidence = 'Supply one UniFi AI Theta camera for the porch.';
  const searches = [{query:'UniFi AI Theta camera',room:'Porch',quantity:1,evidence}];
  for (const requests of [[],searches]) {
    const result = await run(options('Speaker 1: '+evidence+'\nSpeaker 2: '+reply,requests));
    expect(result.plan.pendingProducts?.length).toBeGreaterThan(0);
    expect(result.plan.lines).toEqual([]);
  }
  expect(researchProduct).not.toHaveBeenCalled();
});

it.each(['Cancel the second TV.', 'The TV price is confidential. Cancel it.'])
('keeps research when a later cancellation concerns another item · %s', async reply => {
  await run(options('Supply one UniFi AI Theta camera for the porch. '+reply));
  expect(researchProduct).toHaveBeenCalledOnce();
});
