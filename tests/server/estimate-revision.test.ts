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
vi.mock('../../server/proposals/consultations/estimate-ai', () => ({ estimateAI: vi.fn() }));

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
