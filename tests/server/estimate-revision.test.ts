import { expect, it, vi } from 'vitest';
import { estimateAI, type EstimatePass, type EstimateOptions } from '../../server/proposals/consultations/estimate-ai';
import { reviewEstimate } from '../../server/proposals/consultations/estimate-engineering';
import { reviseEstimate } from '../../server/proposals/consultations/estimate-revision';
import { searchEstimateCatalog } from '../../server/proposals/consultations/estimate-search';

vi.mock('../../server/proposals/consultations/estimate-engineering', () => ({
  designFeedback: () => [],
  reviewEstimate: vi.fn(),
}));
vi.mock('../../server/proposals/consultations/estimate-search', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../server/proposals/consultations/estimate-search')>()),
  searchEstimateCatalog: vi.fn(async () => [{ id: 'matched' }]),
}));
vi.mock('../../server/proposals/consultations/estimate-ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../server/proposals/consultations/estimate-ai')>()),
  estimateAI: vi.fn(),
}));

function pass(parts: string[], searches: string[]): EstimatePass {
  return {
    plan: {
      title: 'Entry control',
      summary: 'Entry',
      scope: '',
      assumptions: [],
      rooms: ['Hall'],
      labor: [],
      finished: false,
      lines: parts.map((name) => ({
        name,
        productId: name,
        quantity: 1,
        room: 'Hall',
        key: name,
        source: 'pricelist',
        manufacturer: 'Sample',
        model: name,
        sku: name,
        category: 'Entry',
        system: 'Entry',
        note: '',
        priceCents: 1000,
        costCents: 100,
        msrpCents: null,
        laborHoursPerUnit: 1,
        taxable: true,
        imageUrl: '',
      })),
      openQuestions: [],
    },
    evidence: [],
    searches,
  };
}
const opts = { transcript: 'Add entry control in the Hall.' } as EstimateOptions;
it('uses Engineering feedback, rechecks the changed design and caps further corrections', async () => {
  const review = { status: 'completed', findings: ['Critical · Missing lock receiver.'], searches: 2, costCents: 16 };
  vi.mocked(reviewEstimate)
    .mockResolvedValueOnce(review)
    .mockResolvedValueOnce({ ...review, costCents: 13, searches: 1 });
  vi.mocked(estimateAI)
    .mockResolvedValueOnce(pass(['Lock', 'Bridge'], []))
    .mockResolvedValueOnce(pass(['Lock', 'Bridge', 'Receiver'], ['additional transmitter']));
  const result = await reviseEstimate(opts, 'test', Date.now() + 180000, pass(['Lock'], ['Bridge']));
  expect(result.revisions.map((x) => x.added)).toEqual([['1 × Bridge · Hall'], ['1 × Receiver · Hall']]);
  expect(searchEstimateCatalog).toHaveBeenCalledTimes(2);
  expect(vi.mocked(estimateAI).mock.calls[1][1]?.feedback).toContain('Critical · Missing lock receiver.');
  expect(vi.mocked(reviewEstimate).mock.calls[1][1]).not.toEqual('test');
  expect(result.engineering).toMatchObject({ costCents: 29, searches: 3 });
  expect(result.plan.openQuestions.join(' ')).toContain('additional transmitter');
});
it('preserves the design with a warning when there is no time for a paid correction', async () => {
  vi.clearAllMocks();
  vi.mocked(reviewEstimate).mockResolvedValueOnce({ status: 'pending', findings: [], searches: 0, costCents: 0 });
  const result = await reviseEstimate(opts, 'id', Date.now() + 1000, pass(['Lock'], ['Bridge']));
  expect(result.plan.lines).toHaveLength(1);
  expect(result.plan.openQuestions.join(' ')).toContain('correction window');
  expect(estimateAI).not.toHaveBeenCalled();
});

it('recovers a named specialty product after a standard design without adding fallback assemblies', async () => {
  vi.clearAllMocks();
  vi.mocked(reviewEstimate).mockResolvedValueOnce({ status: 'local', findings: [], searches: 0, costCents: 0 });
  const first = { ...pass(['Mount'], ['Samsung 77 inch S95H']), designed: true, specialtyRecovery: true };
  first.plan.openQuestions = ['Confirm the mounting surface.'];
  const options = [{ id: 'tv', sku: 'QN77S95HAFXZA' }, { id: 'camera', sku: 'UVC-G6-Turret-W' }];
  vi.mocked(searchEstimateCatalog).mockResolvedValueOnce(options as Awaited<ReturnType<typeof searchEstimateCatalog>>);
  vi.mocked(estimateAI).mockResolvedValueOnce(pass(['Mount', 'Samsung S95H'], ['Control4 Halo remote']));
  const result = await reviseEstimate(opts, 'id', Date.now() + 180000, first);
  expect(estimateAI).toHaveBeenCalledTimes(1);
  expect(vi.mocked(estimateAI).mock.calls[0][1]).toMatchObject({ specialtyOnly: true, products: [options[0]] });
  expect(result.revisions).toMatchObject([{ added: ['1 × Samsung S95H · Hall'] }]);
  expect(result.plan.openQuestions).toContain('Confirm the mounting surface.');
  expect(result.plan.openQuestions.join(' ')).toContain('Control4 Halo remote');
});

it('skips specialty buying when the design is for prewire only', async () => {
  vi.clearAllMocks();
  vi.mocked(reviewEstimate).mockResolvedValueOnce({ status: 'local', findings: [], searches: 0, costCents: 0 });
  await reviseEstimate(opts, 'id', Date.now() + 180000,
    { ...pass([], ['Samsung 77 inch S95H']), designed: true, specialtyRecovery: false });
  expect(searchEstimateCatalog).not.toHaveBeenCalled();
  expect(estimateAI).not.toHaveBeenCalled();
});

it('keeps a bespoke product for pricing without a second stock search and retains other sales', async () => {
  vi.clearAllMocks();
  const text = 'Supply one made-to-order soundbar in the hall.';
  const request = {name:'Custom soundbar',query:'Custom soundbar',room:'Hall',quantity:1,evidence:text,status:'needs_price' as const};
  const original = pass(['Studio receiver'],[request.query]);
  original.plan.pendingProducts = [request];
  vi.mocked(reviewEstimate).mockResolvedValueOnce({status:'completed',findings:[],searches:0,costCents:0});
  const result = await reviseEstimate({...opts,transcript:text},'special',Date.now()+180000,original);
  expect(result.plan.lines.map(p=>p.name)).toEqual(['Studio receiver']);
  expect(result.plan.pendingProducts).toEqual([request]);
  expect(result.plan.finished).toBe(false);
  expect(result.gaps.some(g=>g.key==='scope.soundbars')).toBe(true);
  expect(estimateAI).not.toHaveBeenCalled();
  expect(searchEstimateCatalog).not.toHaveBeenCalled();
});

it('keeps site checks visible without paying to search for optional fittings', async () => {
  vi.clearAllMocks();
  vi.mocked(reviewEstimate).mockResolvedValueOnce({ status: 'local', findings: [], searches: 0, costCents: 0 });
  const first = pass(['Floor rack', 'UPS', 'Gateway router', '24 port PoE switch', 'Wireless access point', 'Outdoor access point'], []);
  const result = await reviseEstimate({ ...opts, transcript: 'Provide the rack and wireless kit. All network runs are in place.' },
    'rack', Date.now()+180000, first);
  expect(result.gaps).toContainEqual(expect.objectContaining({key:'rack.management', critical:false}));
  expect(result.plan.lines).toHaveLength(6);
  expect(searchEstimateCatalog).not.toHaveBeenCalled();
  expect(estimateAI).not.toHaveBeenCalled();
});

it('recognizes a speaker system from the catalog without inventing a driver count or hiding missing speakers', async () => {
  const check = async (category: string, name: string, request = '') => {
    vi.clearAllMocks();
    vi.mocked(reviewEstimate).mockResolvedValueOnce({ status: 'local', findings: [], searches: 0, costCents: 0 });
    const first = pass([name], []);
    first.plan.lines[0].category = category;
    first.plan.summary = 'Provide music through the speakers.';
    const transcript = 'Supply the stereo system. Its package includes the speakers and amplifier. '+request;
    return (await reviseEstimate({ ...opts, transcript }, 'stereo', Date.now()+180000, first))
      .gaps.some(g => g.key==='scope.speakers');
  };
  expect(await check('Speakers > Packages', 'Powered stereo system')).toBe(false);
  expect(estimateAI).not.toHaveBeenCalled();
  expect(await check('Speakers > Stage', 'Compact music system', 'Install four new speakers on the patio.')).toBe(true);
  expect(await check('Speakers > Accessories', 'System mounting kit')).toBe(true);
  expect(await check('Controls > Keypads', 'Compact music system')).toBe(true);
  expect(await check('Speakers > Packages', 'Stereo power adapter')).toBe(true);
});
