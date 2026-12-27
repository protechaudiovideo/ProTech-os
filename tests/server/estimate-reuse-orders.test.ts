import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { compileDesign } from '../../server/proposals/consultations/design';
import { estimateLabor, wiringDemand } from '../../server/proposals/consultations/estimate-labor';

const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
const cable = 'NST-CAT6-1000-BLU';
const part = (sku: string, quantity = 1): DraftLine => ({
  key: sku, source: 'pricelist', productId: sku, sku, model: sku, manufacturer: 'Test',
  name: sku === cable ? 'Cat6 cable 1000 ft box' : sku, room: 'Gallery', quantity, priceCents: 100,
  costCents: 50, msrpCents: null, category: 'Equipment', system: '', note: '', taxable: true,
  laborHoursPerUnit: 0.5, imageUrl: '',
});
const plan = (lines: DraftLine[] = [], prewire: PrewireRoute[] = []): DraftPlan => ({
  title: '', scope: '', summary: '', rooms: [], lines, assumptions: [], openQuestions: [], labor: [], finished: false, prewire,
});
const ap = part('AN-520-AP-I', 4);
const cameras = part('UVC-G6-Turret-W', 2);
const verified: PrewireRoute = {
  room: 'Gallery', endpoint: 'camera', access: 'open', status: 'new', locations: 2,
  cablesPerLocation: 1, evidence: 'Pull two new camera cables to the gallery.', path: '', transition: false, cuts: false,
};

it.each([
  'All of the network drops are terminated, tested and usable.',
  'Every Ethernet line is tested and ready for use.',
  'All data runs have already been terminated and tested.',
  'All the runs are already terminated and tested.',
  'All access point feeds have been tested and are working.',
])('does not charge for new cable stock or extra pull labor on fully tested feeds · %s', confirmation => {
  const draft = plan();
  const text = [
    'Installer: ' + confirmation,
    'Client: Keep the network switch in the cabinet.',
    'Installer: Install four Araknis 520 access points in the gallery.',
  ].join('\n');
  compileDesign(draft, [
    { role: 'switch', cites: [2], state: 'existing', room: 'Cabinet', quantity: 1, model: '' },
    { role: 'ap', cites: [3], state: 'include', room: 'Gallery', quantity: 4, model: ap.sku },
  ], [part(ap.sku), part(cable)], text, [], []);
  expect(draft.lines.map(l => [l.sku, l.quantity])).toEqual([[ap.sku, 4]]);
  expect(wiringDemand(draft, text).networkRuns).toBe(0);
  expect(estimateLabor(draft, history, text).some(t => t.newRuns)).toBe(false);
  expect(draft.openQuestions.join(' ')).not.toMatch(/pull|provisional network wiring|cable routes|data runs/i);
  expect(draft.prewire).toEqual([]);
});

it('scopes tested feeds to the named device and leaves separately ordered work intact', () => {
  const text = 'All AP drops are terminated and tested.';
  expect(wiringDemand(plan([ap, cameras]), text).networkRuns).toBe(2);
  expect(wiringDemand(plan([ap, cameras]), 'All camera feeds are certified and ready.').networkRuns).toBe(4);
  const mixed = plan([ap, cameras], [verified]);
  const speech = text + ' ' + verified.evidence;
  expect(wiringDemand(mixed, speech)).toEqual({ networkRuns: 2, shadeRuns: 0, provisional: false });
  expect(estimateLabor(mixed, history, speech).find(t => t.newRuns)?.newRuns).toBe(2);
});

it.each([
  'Have all the network drops been terminated and tested?',
  'All the runs are already terminated and tested?',
  'If all the runs are terminated and tested we can use them.',
  'Most runs are terminated and tested.',
  'The two drops at reception are terminated and tested.',
  'All of the speaker cables are terminated and tested.',
  'All network feeds are terminated but not tested.',
  'All drops will be terminated and tested.',
  'All runs are terminated and tested. One failed.',
  'All runs are terminated and tested. Except the AP feeds.',
  'All drops are terminated and tested. Pull four new network drops.',
  'All feeds are tested and working. Add a dedicated line.',
  'All runs are terminated and tested. The one by the entry no longer works.',
  'All drops are terminated and tested. Pull four ethernet cables.',
])('does not infer universal reuse from limited, invalid or ambiguous statements · %s', text => {
  expect(wiringDemand(plan([ap]), text).networkRuns).toBe(4);
});

it.each([
  'The network stays. Do not add any wires.',
  'Leave our feeds in place and don’t run any more wire.',
  "Please don't pull extra wires.",
  'We will use what is already here. Do not add wire.',
  'No new wires.',
])('does not infer or bill cable when the customer excludes it · %s', text => {
  const draft = plan([ap, cameras]);
  expect(wiringDemand(draft, text).networkRuns).toBe(0);
  expect(estimateLabor(draft, history, text).some(t => t.newRuns)).toBe(false);
});

it('applies wire exclusions only to the affected work', () => {
  expect(wiringDemand(plan([ap,cameras]), 'Do not add any wires for the cameras.').networkRuns).toBe(4);
  expect(wiringDemand(plan([ap]), "Don't add wireless speakers.").networkRuns).toBe(4);
  expect(wiringDemand(plan([cameras]), "I don't want to see any exposed wires.").networkRuns).toBe(2);
  expect(wiringDemand(plan([cameras]), 'Do not add speaker wire.').networkRuns).toBe(2);
  expect(wiringDemand(plan([ap,cameras],[verified]), 'Do not add wire for wireless access points. '+verified.evidence).networkRuns).toBe(2);
});
