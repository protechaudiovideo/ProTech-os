import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isResearchEnabled, researchProduct } from '../../server/openrouter/research';
import { setProposalsContext } from '../../server/proposals';
import { estimateAI, type EstimateOptions } from '../../server/proposals/consultations/estimate-ai';
import { reviseEstimate } from '../../server/proposals/consultations/estimate-revision';
import { consultationQuotePatch } from '../../server/proposals/consultations/materialize';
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

async function read(query: string, evidence: string, blind = false) {
  const answer = {
    title: 'Test', summary: 'Studio', scope: 'Equipment', assumptions: [], items: [],
    questions: [], searches: [{ query, room: 'Studio', quantity: 1, evidence }],
  };
  const opts = {
    db, transcript: evidence, rulesText: '', apiKey: 'mock', blind, onUsage: vi.fn(), signal: AbortSignal.timeout(30000),
    fetch: vi.fn(async () => Response.json({
      status: 'completed', usage: { input_tokens: 30, output_tokens: 20 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }],
    })),
  } satisfies EstimateOptions;
  const first = await estimateAI(opts);
  const result = await reviseEstimate(opts, 'private-test', Date.now() + 80000,
    { ...first, designed: true, specialtyRecovery: true });
  return { ...result, calls: opts.fetch.mock.calls.length };
}

it.each([true, false])('uses the priced catalog without another model call when research is off, blind=%s', async blind => {
  await db.execute(sql`insert into proposals.products
    (id,tenant_id,name,manufacturer,manufacturer_norm,sku,sku_norm,pricing_status,search_text,price_cents,created_at,updated_at)
    values ('speaker','protech','Studio Speaker','Audio','audio','SPEAK-A45','speak-a45','verified','studio speaker speak-a45',7900,'now','now')`);
  vi.mocked(isResearchEnabled).mockResolvedValueOnce(false);
  const result = await read('SPEAK-A45', 'Install a SPEAK-A45 speaker in the Studio.', blind);
  expect(result.calls).toBe(1);
  expect(result.plan.lines).toMatchObject([{ productId: 'speaker', priceCents: 7900, room: 'Studio' }]);
  expect(result.plan.pendingProducts).toBeUndefined();
  expect(researchProduct).not.toHaveBeenCalled();
  vi.mocked(isResearchEnabled).mockReset().mockResolvedValue(true);
});

const arm = { name: 'Example Wall Monitor Arm', manufacturer: 'Ergotron', sku: 'MX-567',
  description: 'Wall arm', priceCents: 25000, sources: ['https://www.ergotron.com/en/products/mx-567'] };
const lookup = () => read('Monitor wall arm for Taylor', 'Install a monitor wall arm in the Studio.');
it('attaches an official product suggestion to this quote without adding a catalog price or sharing the customer name', async () => {
  vi.mocked(researchProduct).mockResolvedValueOnce(arm);
  const result = await lookup();
  expect(researchProduct).toHaveBeenCalledTimes(1);
  expect(vi.mocked(researchProduct).mock.calls[0][1].query).toBe('Ergotron wall mount monitor arm');
  const p = consultationQuotePatch(result.plan);
  expect(p.pendingProducts).toMatchObject([{
    room: 'Studio', quantity: 1, sku: arm.sku, name: arm.name, sourceUrl: arm.sources[0],
    referencePriceCents: 25000, status: 'needs_review',
  }]);
  expect(p.pendingProducts[0]).not.toHaveProperty('evidence');
  expect(p.pendingProducts[0]).not.toHaveProperty('productId');
  expect(result.plan.lines).toEqual([]);
  expect(result.plan.finished).toBe(false);
  expect((await db.execute(sql`select id from proposals.products where sku='MX-567'`)).rows).toHaveLength(0);
});

it('leaves uncertain results unpriced and unlinked', async () => {
  for (const bad of [{ name:'Desk Monitor Arm' }, { sources:['https://ergotron.com.example.com/MX-567'] },
    { sources:['https://www.ergotron.com/other-model'] }, { manufacturer:'Example' }]) {
    vi.mocked(researchProduct).mockResolvedValueOnce({ ...arm, ...bad });
    const { plan } = await lookup();
    expect(plan.pendingProducts?.[0].sourceUrl).toBeUndefined();
    expect(plan.lines).toEqual([]);
  }
});

it('keeps new product research on the draft and uses a single focused correction for the other unresolved item', async () => {
  await db.execute(sql`insert into proposals.products
    (id,tenant_id,name,manufacturer,manufacturer_norm,sku,sku_norm,pricing_status,search_text,price_cents,created_at,updated_at)
    values ('device','protech','Studio Soundbar','Audio','audio','M-77','m-77','verified','studio soundbar',72000,'now','now')`);
  vi.mocked(researchProduct).mockResolvedValueOnce(arm);
  const evidence = 'Add a monitor wall arm in the Studio.';
  const other = 'Add one soundbar in the Studio.';
  const calls: { requests?: { query: string }[] }[] = [];
  const opts: EstimateOptions = {
    db, transcript: evidence + ' ' + other, rulesText: '', apiKey: 'mock', onUsage: vi.fn(), signal: AbortSignal.timeout(30000),
    standards: { text: '', skus: [], topics: [], hold: false },
    fetch: async (_url, init) => {
      calls.push(JSON.parse(JSON.parse(String(init?.body)).input));
      const data = calls.length === 1 ? {
        title: 'Test', summary: 'Studio', scope: 'Equipment', assumptions: [], items: [], questions: [],
        searches: [
          { query: 'Monitor wall arm', room: 'Studio', quantity: 1, evidence },
          { query: 'Studio Soundbar', room: 'Studio', quantity: 1, evidence: '[2]' },
        ],
      } : { items: [{ request: 1, productId: 'device', room: 'Studio', system: 'Audio', quantity: 1,
        basis: 'requested', citations: ['[2]'], reason: '' }] };
      return Response.json({
        status: 'completed', usage: { input_tokens: 30, output_tokens: 20 },
        output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(data) }] }],
      });
    },
  };
  const first = await estimateAI(opts);
  const result = await reviseEstimate(opts, 'mixed', Date.now() + 80000,
    { ...first, designed: true, specialtyRecovery: true });
  expect(calls).toHaveLength(2);
  expect(calls[1].requests).toMatchObject([{ query: 'Studio Soundbar' }]);
  expect(result.plan.lines).toMatchObject([{ productId: 'device', priceCents: 72000 }]);
  expect(result.plan.pendingProducts).toMatchObject([{ sku: arm.sku, sourceUrl: arm.sources[0] }]);
  expect(researchProduct).toHaveBeenCalledOnce();
});

it('keeps an unfamiliar branded device on the draft without sharing the room or inventing a price', async () => {
  const candidate = { name:'Epson 4K projector', manufacturer:'Epson', sku:'PJ-447',
    description:'Theater projector', priceCents:null, sources:['https://epson.com/projectors/PJ-447'] };
  vi.mocked(researchProduct).mockResolvedValueOnce(candidate);
  const result = await read('Epson 4K projector', 'Include one Epson 4K projector for the Studio.');
  expect(researchProduct).toHaveBeenCalledOnce();
  expect(vi.mocked(researchProduct).mock.calls[0][1].query).toBe('Epson 4K projector');
  expect(result.plan.pendingProducts).toMatchObject([{sku:'PJ-447',room:'Studio',status:'needs_review'}]);
  expect(result.plan.lines).toHaveLength(0);
});

it('does not forward arbitrary model text or generalize an explicit model', async () => {
  await read('Epson 4K projector ABC55 for Taylor', 'Include the Epson 4K projector ABC55 in the Studio.');
  expect(researchProduct).not.toHaveBeenCalled();
});

it('accepts descriptive manufacturer pages only for unpriced suggestions with complete part boundaries', async () => {
  const mount = { name:'Premier Mount Manual Pull Down', manufacturer:'MantelMount', sku:'MM700',
    description:'Mount', priceCents:28000, sources:['https://www.mantelmount.com/products/mm700-premier-mount'] };
  for (const slug of ['mm700-premier-mount','mm700a-premier-mount','mm700-pro-premier-mount','mm700-unrelated-product','mm700-b']) {
    const candidate = {...mount,sources:[mount.sources[0].replace('mm700-premier-mount',slug)]};
    vi.mocked(researchProduct).mockResolvedValueOnce(candidate);
    const result = await read('Manual MantelMount', 'Supply one manual mantle mount for the Studio.');
    expect(result.plan.pendingProducts?.[0].sourceUrl).toBe(slug==='mm700-premier-mount'?candidate.sources[0]:undefined);
    expect(result.plan.lines).toEqual([]);
  }
});
