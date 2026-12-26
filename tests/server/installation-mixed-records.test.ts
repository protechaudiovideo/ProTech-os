import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';
import { installationLabor } from '../../server/proposals/consultations/installation-labor';
import { installationScope } from '../../server/proposals/consultations/installation-scope';
import { prewireAllowance } from '../../server/proposals/consultations/prewire';

const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
const data: PrewireRoute = {
  room: 'Office', endpoint: 'data', status: 'new', locations: 1, cablesPerLocation: 2, access: 'open',
  transition: false, cuts: false, path: '', evidence: 'We will run two Cat6 cables to the Office wall plate before drywall.',
};
const speakers: PrewireRoute = {
  ...data, room: 'Library', endpoint: 'speaker', locations: 3, evidence: 'speaker wire to three spots',
};
const stock: DraftLine = {
  name: 'Cat6 cable box', quantity: 4, laborHoursPerUnit: 0, room: 'Office',
  key: 'wire', source: 'pricelist', productId: 'wire', sku: 'wire', model: '', note: '',
  system: 'Network', category: '', manufacturer: '', priceCents: 500, costCents: 200,
  msrpCents: null, taxable: true, imageUrl: '',
};
const dataWork = data.evidence + ' We will take measured photos in the Office before the walls close. ' +
  'We will return after drywall to fit the Office jacks.';
const promise = 'We will run speaker wire to three spots in the Library, leave concealed loops, take photos and record measurements.';
const copy = 'Photograph the concealed speaker loops in the Library and record measurements.';
function draft(speaker: PrewireRoute = speakers): DraftPlan {
  return {
    title: '', summary: '', scope: copy, rooms: ['Office', 'Library'], prewire: [data, speaker],
    finished: true, assumptions: [], openQuestions: [], lines: [{ ...stock }], labor: [],
  };
}

describe('independent concealed speaker and data records', () => {
  it('uses the verified map in the real estimator and charges each position once, regardless of wire count', () => {
    const p = draft();
    const transcript = dataWork + ' ' + promise;
    const w = prewireAllowance(p, history, transcript, [], () => {});
    expect(w.staged.records).toEqual(new Map([['office', 0.1]]));
    expect(w.basis).toContain('0.1 crew h for measured location records');
    expect(installationLabor(p, transcript, copy, [], undefined, w.basis)).toEqual([]);
    expect(installationLabor(p, transcript, copy, [], undefined, w.basis, w.staged.records))
      .toMatchObject([{ key: 'concealed-records', room: 'Library', target: 0.3 }]);
    expect(w.staged.records).toEqual(new Map([['office', 0.1]]));
    for (let i = 0; i < 2; i++) {
      const tasks = estimateLabor(p, history, transcript, copy);
      expect(tasks).toMatchObject([
        { newRuns: 8, hours: 3.65 },
        { task: 'Measure and photograph concealed speaker wire locations', hours: 0.3 },
      ]);
      expect(p.labor.map(l => l.key)).toEqual(['task-cable', 'task-concealed-records']);
      expect(p.labor[1].room).toBe('Library');
    }
  });

  it('accepts measured photos stated in both places', () => {
    const text = promise.replace('take photos and record measurements', 'take measured photos');
    const scope = 'Provide measured photos of concealed speaker loops in the Library.';
    expect(estimateLabor(draft(), history, dataWork + ' ' + text, scope))
      .toMatchObject([{ hours: 3.65 }, { hours: 0.3 }]);
  });

  it('describes the measured speaker work and the data return in the output scope', () => {
    const p = draft();
    const text = dataWork + ' ' + promise;
    const tasks = estimateLabor(p, history, text, copy);
    installationScope(p, text, tasks, [], copy);
    expect(p.scope).toContain('photograph the concealed speaker wiring and record measurements');
    expect(p.scope).toContain('return for trim to finish and test the agreed data connections');
  });

  it('holds both records after an unscoped cancellation', () => {
    expect(estimateLabor(draft(), history, dataWork + ' ' + promise + ' Skip those photos.', copy))
      .toMatchObject([{ newRuns: 8, hours: 3.55 }]);
  });

  it('does not infer physical positions from the number of wires alone', () => {
    const evidence = 'three speaker wires';
    const p = draft({ ...speakers, evidence });
    const spoken = promise.replace(speakers.evidence!, evidence);
    expect(estimateLabor(p, history, dataWork + ' ' + spoken, copy))
      .toMatchObject([{ newRuns: 8, hours: 3.65 }]);
  });

  it.each([
    ['Library', 3.65, 0.3, 0],
    ['Office', 3.55, 0, 0.3],
    ['Den', 3.65, 0, 0.3],
  ] as const)('applies existing documentation in %s only to the right task', (room, wiring, credit, hours) => {
    const p = draft();
    p.lines.push({
      ...stock, name: 'Measured photos', sku: 'record', productId: 'record', key: 'record', category: 'Labor',
      room, quantity: 1, laborHoursPerUnit: 0.3,
    });
    expect(estimateLabor(p, history, dataWork + ' ' + promise, copy))
      .toMatchObject([{ newRuns: 8, hours: wiring }, { credit, hours }]);
  });

  it.each([
    ['unnamed speakers', promise.replace(' in the Library', ''), copy],
    ['the wrong room', promise.replace('Library', 'Den'), copy],
    ['a combined record', promise.replace('Library', 'Library and Office'), copy],
    ['an owner promise', 'Owner: ' + promise, copy],
    ['a withdrawal', promise + ' Skip the Library photos.', copy],
    ['an unresolved visit', promise.replace('We will', 'We might'), copy],
    ['missing speaker scope', promise, 'Photograph the data outlet in the Office.'],
    ['the wrong scope location', promise, copy.replace('Library', 'Loft')],
    ['no concealed loops', promise.replace('leave concealed loops, ', ''), copy],
    ['a different count', promise.replace('three spots', 'four spots'), copy],
  ])('keeps the verified data records without an additional charge for %s', (_, speech, scope) => {
    const p = draft();
    const tasks = estimateLabor(p, history, dataWork + ' ' + speech, scope);
    expect(tasks).toMatchObject([{ newRuns: 8, hours: 3.65 }]);
    expect(p.labor.map(l => l.key)).toEqual(['task-cable']);
  });

  it.each([
    ['Office', {}],
    ['Office — rear speakers', {}],
    ['Home Office', {}],
    ['General', {}],
    ['Library', { provisional: true }],
    ['Library', { status: 'others' as const }],
    ['Library', { access: 'unknown' as const }],
  ] as const)('holds same-area or unverified records in %s', (room, changes) => {
    const p = draft({ ...speakers, ...changes, room });
    const text = dataWork + ' ' + promise.replace('Library', room);
    expect(estimateLabor(p, history, text, copy.replace('Library', room))
      .some(t => t.task.includes('concealed speaker'))).toBe(false);
  });

  it('does not add a task against a partial map, repeated route, excluded room or prior manual coverage', () => {
    const p = draft();
    const text = dataWork + ' ' + promise;
    const w = prewireAllowance(p, history, text, [], () => {});
    const labor = (map = w.staged.records, excluded: string[] = []) =>
      installationLabor(p, text, copy, excluded, undefined, w.basis, map);
    expect(labor(new Map())).toEqual([]);
    expect(labor(new Map([['office', 0.3]]))).toEqual([]);
    expect(labor(new Map([['', 0.1]]))).toEqual([]);
    expect(labor(w.staged.records, ['Library'])).toEqual([]);
    p.prewire!.push({ ...speakers });
    expect(labor()).toEqual([]);
    p.prewire!.pop();
    p.labor.push({ key: 'prior', room: 'Library', description: 'Measured photos', hours: 0.3, note: '' });
    expect(labor()).toEqual([]);
  });
});
