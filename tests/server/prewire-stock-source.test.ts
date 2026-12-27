import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { addInstallationMaterials } from '../../server/proposals/consultations/installation-materials';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';
import { cleanTranscript, compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';

const stock = 'NST-CAT6-1000-BLU';
function line(room: string, sku = stock): DraftLine {
  return {
    room, sku, quantity: 1, productId: sku, key: room, name: sku === stock ? 'Cat6 (1,000 ft) cable' : 'Araknis Access Point',
    source: 'pricelist', category: '', system: '', manufacturer: '', model: sku, priceCents: 12300, costCents: 9100,
    taxable: true, msrpCents: null, note: '', imageUrl: '', laborHoursPerUnit: sku === stock ? 0 : 0.5,
  };
}
const wire = (room: string, evidence: string, reuse = false): PrewireRoute => ({
  room, evidence, locations: 1, cablesPerLocation: 1, endpoint: 'ap', status: reuse ? 'reuse' : 'new',
  path: '', access: reuse ? 'unknown' : 'attic', transition: false, cuts: false,
});
const passed = 'The lounge and studio Cat6 lines tested fine and are ready for both radios.';
const pull = 'For the library please pull one new Cat6 through the attic using the cable I have left on my spool.';

function estimate(text: string[], rows: PrewireRoute[], rooms: string[]) {
  const transcript = text.join('\n');
  const speech = cleanTranscript(transcript), questions = new Set<string>();
  const readings = rows.map(r => ({ ...r, cites: [speech.indexOf(r.evidence) + 1] }));
  const verified = verifyPrewire(readings, speech, /@/, questions);
  const prewire = completeRoutes(verified, speech, questions);
  const plan: DraftPlan = {
    title: '', scope: '', summary: '', rooms, prewire, lines: [], labor: [], assumptions: [],
    openQuestions: [...questions], finished: true,
  };
  const requirements = rooms.map((room, i): Requirement => ({
    role: 'ap', room, quantity: 1, model: '', state: 'include', cites: [i + 1],
  }));
  const catalog = [line('Equipment'), line('Stock', 'AN-520-AP-I')];
  const proof: { lineKey: string; quote: string }[] = [];
  compileDesign(plan, requirements, catalog, transcript, proof, []);
  addInstallationMaterials(plan, catalog, transcript, proof, requirements);
  const tasks = estimateLabor(plan, { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] }, transcript);
  return { prewire, boxes: plan.lines.filter(l => l.sku === stock).map(l => l.quantity), tasks, q: plan.openQuestions };
}

const rooms = ['Lounge', 'Studio', 'Library'];
const aps = rooms.map(room => 'Install one new indoor access point in the ' + room + '.');
const tested = [wire('Lounge', passed, true), wire('Studio', passed, true)];

it('accounts for one named new pull separately from two tested lines and a leftover spool', () => {
  const { prewire, boxes, tasks, q } = estimate([...aps, passed, pull], [...tested, wire('Library', pull)], rooms);
  expect(prewire.map(r => [r.room, r.status])).toEqual([
    ['Lounge', 'reuse'], ['Studio', 'reuse'], ['Library', 'new'],
  ]);
  expect(boxes).toEqual([]);
  expect(tasks.filter(t => t.newRuns)).toHaveLength(1);
  expect(tasks.find(t => t.newRuns)).toMatchObject({ newRuns: 1, hours: 0.85, basis: expect.stringContaining('Library') });
  expect(q.join(' ')).not.toMatch(/stock quantity|provisional network|wiring routes/);
  expect(q.join(' ')).toContain('jacket rating');
});

it.each([
  'ProTech will pull a Cat6 cable to the office in the attic from our open roll.',
  'Please run one new Ethernet cable to the office through the attic from my reel.',
  'For the office we will pull one new data line using the customer’s spool.',
  'Pull one Cat6 to the office from the owner’s leftover spool.',
  'Pull one Cat6 to the office with the rest of my roll.',
  'Run one new Cat6 line to the office using client-supplied cable.',
  'For the office run one Ethernet cable using one of our rolls.',
  'Pull one Cat6 line to the office using the cable I have left on the spool.',
  'The owner is providing the spool, we will pull one new Cat6 to the office.',
])('keeps the pull without treating the entire package as sold (%#)', text => {
  const result = estimate([text], [wire('Office', text)], []);
  expect(result.boxes).toEqual([]);
  expect(result.prewire).toMatchObject([{ room: 'Office', status: 'new', locations: 1, cablesPerLocation: 1 }]);
  expect(result.tasks.filter(t => t.newRuns)).toMatchObject([{ newRuns: 1 }]);
});

it('preserves an independent order and never charges installation per box', () => {
  const trunk = 'Pull one new Cat6 line to the cafe through the attic.';
  const sale = 'Please supply two boxes of blue Cat6.';
  const result = estimate([pull, trunk, sale], [wire('Library', pull), wire('Cafe', trunk)], []);
  expect(result.boxes).toEqual([2]);
  expect(result.tasks.filter(t => t.newRuns)).toMatchObject([{ newRuns: 2 }]);
});

it('uses the standard cable allowance when a different room needs our stock', () => {
  const run = 'Pull one new Cat6 line to the cafe through the attic.';
  const speaker = 'Run a speaker cable from my roll in the gym.';
  const result = estimate([speaker, run], [wire('Cafe', run)], []);
  expect(result.boxes).toEqual([1]);
  expect(result.tasks.filter(t => t.newRuns)).toMatchObject([{ newRuns: 1 }]);
});

it.each([
  'Do not pull one new Cat6 from my spool to the office.',
  'The owner will run one new Cat6 from their spool to the office.',
  'If needed, pull one new Cat6 from my spool to the office.',
  'Could you run one new Ethernet line to the office from my spool?',
  'I have a spool of Cat6 for the office.',
  'Maybe run one new Cat6 line to the office using my roll.',
  'Client: We will pull one new Cat6 from our spool to the office ourselves.',
])('never turns uncertain or supplied stock into an authorized pull (%#)', text => {
  const result = estimate([text], [wire('Office', text)], []);
  expect(result.boxes).toEqual([]);
  expect(result.prewire.some(r => r.status === 'new' && r.locations && r.cablesPerLocation)).toBe(false);
  expect(result.tasks.some(t => t.newRuns)).toBe(false);
});

it('does not infer quantities from an inventory total or multiply a repeated pull', () => {
  const text = 'Run new Cat6 from my spool to the office.';
  const unknown = estimate([text], [{ ...wire('Office', text), locations: null, cablesPerLocation: null }], []);
  expect(unknown.boxes).toEqual([]);
  expect(unknown.tasks.some(t => t.newRuns)).toBe(false);
  const repeat = estimate([pull], [wire('Library', pull), wire('Library', pull)], []);
  expect(repeat.tasks.filter(t => t.newRuns)).toMatchObject([{ newRuns: 1 }]);
});

it.each([
  'Those cables actually failed.',
  'Replace the studio feed instead.',
  'The studio drop is broken.',
])('does not certify a disputed line after a later correction (%#)', change => {
  const result = estimate([passed, change], tested, []);
  expect(result.prewire.some(r => r.room === 'Studio' && r.status === 'reuse')).toBe(false);
});

it('does not apply a test to an unnamed room', () => {
  const result = estimate([passed], [...tested, wire('Booth', passed, true)], []);
  expect(result.prewire.some(r => r.room === 'Booth' && r.status === 'reuse')).toBe(false);
});

it('does not sell replacement pulls for disputed wiring without a new request', () => {
  const text = [...aps, passed, 'The studio cable actually failed.', pull];
  const result = estimate(text, [...tested, wire('Library', pull)], rooms);
  expect(result.prewire).toMatchObject([
    { room: 'Lounge', status: 'reuse' }, { room: 'Studio', status: 'unknown' }, { room: 'Library', status: 'new' },
  ]);
  expect(result.tasks.filter(t => t.newRuns)).toMatchObject([{ newRuns: 1 }]);
  expect(result.boxes).toEqual([]);
});

it('preserves manually entered and client-owned stock when removing generated allowances', () => {
  const client: DraftLine = { ...line('Client'), key: 'L1', clientSupplied: true };
  const manual = line('Manual');
  const plan: DraftPlan = {
    title: '', scope: '', summary: '', rooms: ['Library'], prewire: [wire('Library', pull)], lines: [manual, client, line('D3')],
    labor: [], assumptions: [], openQuestions: [], finished: true,
  };
  const proof = plan.lines.map(l => ({ lineKey: l.key, quote: pull }));
  addInstallationMaterials(plan, [line('Catalog')], pull, proof);
  expect(plan.lines).toEqual([manual, client]);
  expect(proof.map(p => p.lineKey)).toEqual(['Manual', 'L1']);
  const previous = structuredClone(plan);
  addInstallationMaterials(plan, [line('Catalog')], pull, proof);
  expect(plan).toEqual(previous);
});
