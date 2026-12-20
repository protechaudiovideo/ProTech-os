import { expect, it } from 'vitest';
import type { DraftPlan } from '@shared/schema/consultations';
import type { EstimateHistory } from '@shared/estimating';
import { estimateCompleteness } from '../../server/proposals/consultations/estimate-completeness';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';
import { completeRoutes } from '../../server/proposals/consultations/prewire-extraction';

const history: EstimateHistory = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
const base = {
  hours: 0,
  checks: [],
  gaps: [],
  engineering: { findings: [], status: 'local', costCents: 0, searches: 0 },
};
function plan(text: string[]): DraftPlan {
  return {
    title: '',
    scope: '',
    summary: '',
    assumptions: [],
    rooms: [],
    lines: [],
    labor: [],
    openQuestions: [],
    prewire: completeRoutes([], text, new Set()),
    finished: false,
  };
}

it('recovers confirmed labor without hardware but keeps a visible labor-only hold', () => {
  const input = ['Prewire only. Equipment installation excluded.', 'Run six drops before drywall.'];
  const p = plan(input);
  const laborTasks = estimateLabor(p, history, input.join(' '));
  expect(laborTasks[0]).toMatchObject({ newRuns: 6, hours: 3.6 });
  const status = estimateCompleteness(p, { ...base, laborTasks, hours: 3.6 });
  expect(status).toMatchObject({ status: 'incomplete', wiring: { runs: 6, unresolved: 0, crewHours: 3.6 } });
  expect(status.priorities[0]).toContain('Labor only');
});

it('never converts an empty result, ambiguous counts or separate ownership into a finished estimate', () => {
  const p = plan(['Pull new network cable through finished walls.']);
  const laborTasks = estimateLabor(p, history, '');
  const status = estimateCompleteness(p, { ...base, laborTasks });
  expect(status.wiring).toMatchObject({ runs: 0, unresolved: 1, crewHours: 0 });
  expect(status.status).toBe('incomplete');
  expect(status.priorities[0]).toContain('No verified items');
  expect(plan(['The builder will pull six drops.']).prewire).toEqual([]);
  expect(plan(['We run an office.']).prewire).toEqual([]);
});

it('separates verified partial labor from unresolved routes and prioritizes blocked systems without repricing', () => {
  const p = plan(['Run six drops before drywall.']);
  p.prewire!.push({ ...p.prewire![0], room: 'Hall', cablesPerLocation: null });
  p.openQuestions = Array.from({ length: 27 }, (_, i) => 'Question ' + i);
  const laborTasks = estimateLabor(p, history, '');
  const before = structuredClone(p);
  const summary = estimateCompleteness(p, {
    ...base,
    laborTasks,
    hours: 3.6,
    options: ['Future cameras', 'Future cameras'],
    gaps: [{ key: 'scope.access points', question: 'Missing access points', critical: true }],
  });
  expect(summary.wiring).toMatchObject({ runs: 6, unresolved: 1, crewHours: 3.6 });
  expect(summary.priorities).toHaveLength(5);
  expect(summary.priorities).toContain('Missing access points');
  expect(summary.priorities.join(' ')).toContain('Hall');
  expect(summary.options).toEqual(['Future cameras']);
  expect(p).toEqual(before);
});

it('uses new access points, never boxes, for a clearly provisional route allowance', () => {
  const p = plan([]);
  p.lines.push({
    name: 'Cat 6 cable box',
    category: 'network',
    quantity: 12,
    laborHoursPerUnit: 0.01,
    key: 'cable',
    source: 'pricelist',
    sku: 'C6',
    manufacturer: '',
    model: '',
    productId: 'wire',
    room: 'Office',
    system: 'Network',
    note: '',
    priceCents: 100,
    costCents: 50,
    msrpCents: null,
    taxable: true,
    imageUrl: '',
  });
  p.lines.push({ ...p.lines[0], key: 'device', name: 'Access point', quantity: 5, laborHoursPerUnit: 0.5 });
  const laborTasks = estimateLabor(p, history, 'Finished home');
  expect(estimateCompleteness(p, { ...base, laborTasks, hours: 2.5 })).toMatchObject({
    status: 'incomplete',
    wiring: { runs: 5, provisionalRuns: 5, unresolved: 1, crewHours: 5.75, bulkCable: true },
  });
  expect(p.lines[0].laborHoursPerUnit).toBe(0);
  expect(p.lines[1].laborHoursPerUnit).toBe(0.5);
});

it('holds unsupported wiring promises without erasing reuse instructions or other work', () => {
  const p = plan([]);
  p.scope = 'Configure the router. Pull new cabling through existing walls. Test the existing cables.';
  p.summary = 'Install new network cables.';
  const laborTasks = estimateLabor(p, history, 'Wiring by the electrician.');
  expect(p.scope).toBe('Configure the router. Test the existing cables.');
  expect(p.summary).toBe('');
  expect(estimateCompleteness(p, { ...base, laborTasks })).toMatchObject({
    status: 'incomplete',
    wiring: { runs: 0, unresolved: 1, crewHours: 0 },
  });
});
