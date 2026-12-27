import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { addInstallationMaterials } from '../../server/proposals/consultations/installation-materials';
import { estimateLabor, wiringDemand } from '../../server/proposals/consultations/estimate-labor';

const allowance = 'Parts & Materials';
const part = (sku: string, key: string, quantity = 1): DraftLine => ({
  sku, key, productId: sku, model: sku, name: sku, source: 'pricelist', manufacturer: 'Example', quantity,
  category: 'Equipment', room: 'Studio', system: '', note: '', imageUrl: '', priceCents: 9800, costCents: 3500,
  msrpCents: null, laborHoursPerUnit: 0.25, taxable: true,
});
const request = 'Install the display and its mounting bracket in the studio.';
const handoff = 'Client: She will handle all the cabling. She has the screws, clips and all the small mounting supplies.';
const pull: PrewireRoute = {
  room: 'Studio', endpoint: 'camera', status: 'new', access: 'open', path: '', transition: false, cuts: false,
  locations: 2, cablesPerLocation: 1, evidence: 'Pull two new camera cables to the studio.',
};
const plan = (lines: DraftLine[], prewire: PrewireRoute[] = []): DraftPlan => ({
  title: '', summary: '', scope: '', lines, rooms: ['Studio'], labor: [], prewire, assumptions: [],
  openQuestions: ['Confirm wall structure.'], finished: false,
});
function materials(speech: string, extra: DraftLine[] = [], runs: PrewireRoute[] = []) {
  const draft = plan([part('Display', 'L1'), part('Bracket', 'L2'), ...extra], runs);
  const proof = draft.lines.map(({ key }) => ({ lineKey: key, quote: request }));
  const apply = () => addInstallationMaterials(draft, [part(allowance, '')], request + '\n' + speech, proof);
  apply();
  return { draft, proof, apply };
}

it.each([
  handoff,
  'The builder will provide all installation supplies for the entire project.',
  'Customer: We have all incidental materials.',
])('credits complete coverage without removing ordered equipment or approvals · %s', text => {
  const { draft, proof, apply } = materials(text, [part(allowance, 'D3')]);
  expect(draft.lines).toEqual([part('Display', 'L1'), part('Bracket', 'L2')]);
  expect(proof.map(p => p.lineKey)).toEqual(['L1', 'L2']);
  expect(draft.openQuestions).toContain('Confirm wall structure.');
  apply();
  expect(draft.lines).toHaveLength(2);
  expect(materials(text, [part(allowance, 'manual')]).draft.lines.at(-1)?.key).toBe('manual');
});

it.each([
  'The contractor has all the mounting supplies.',
  'The owner has all installation supplies for the basement.',
  'The builder may have all installation supplies.',
  'Installer: We have all installation materials.',
  'Client: I have to order all installation supplies.',
  'The builder has all the installation supplies?',
  'Private: The contractor has all installation materials.',
  handoff + '\nInstaller: We will take care of the fasteners.',
  handoff.replace('all the small', 'most of the small'),
  handoff.replace('all the cabling', 'the cabling in the den'),
  handoff + '\nInstaller: We will provide the fasteners.',
  handoff + '\nClient: Actually, use yours instead.',
  handoff + '\nClient: Include the small parts allowance.',
])('keeps one standard allowance for partial, uncertain or changed coverage · %s', text => {
  const { draft } = materials(text);
  expect(draft.lines.filter(l => l.sku === allowance)).toMatchObject([{ quantity: 1, priceCents: 9800 }]);
});

it('keeps distinct contracted pulls and the allowance for additional wiring work', () => {
  const { draft } = materials(handoff + '\n' + pull.evidence, [], [pull]);
  expect(draft.lines.some(l => l.sku === allowance)).toBe(true);
  expect(draft.prewire).toEqual([pull]);
});

const feeds = () => plan([part('AN-520-AP-I', 'L1', 3), part('UVC-G6-Turret-W', 'L2', 2)]);
const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
it.each([
  'Every Ethernet cable passed the test.',
  'All network lines came back clean, alarm wires are tagged.',
  'All our data feeds tested good.',
])('avoids inferred cable and pull time after confirmed full test results · %s', text => {
  const draft = feeds();
  expect(wiringDemand(draft, text).networkRuns).toBe(0);
  expect(estimateLabor(draft, history, text).some(t => t.newRuns)).toBe(false);
});

it('limits the test to the named family and preserves a separately confirmed route', () => {
  const text = 'All AP feeds came back clean.';
  const draft = feeds();
  expect(wiringDemand(draft, text).networkRuns).toBe(2);
  expect(wiringDemand(draft, 'All camera runs have passed their tests.').networkRuns).toBe(3);
  draft.prewire = [pull];
  expect(wiringDemand(draft, text + ' ' + pull.evidence)).toEqual({ networkRuns: 2, shadeRuns: 0, provisional: false });
});

it.each([
  'Some network runs came back clean.',
  'All network runs came back clean in the lobby.',
  'All network runs came back clean, last year when the audio lines were pulled.',
  'All network runs came back clean?',
  'All network lines came back clean, except for the office.',
  'All network runs came back clean. One failed.',
  'All network lines came back clean. Add a new data drop.',
  'All speaker lines came back clean.',
  'All AP drops came back clean, but the cables are too short.',
])('preserves inferred pulls without clear evidence for these devices · %s', text => {
  expect(wiringDemand(feeds(), text).networkRuns).toBe(5);
});
