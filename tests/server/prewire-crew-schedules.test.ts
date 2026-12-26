import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { cleanTranscript } from '../../server/proposals/consultations/design';
import { applyCrewCommitments } from '../../server/proposals/consultations/crew-commitments';
import { estimateLabor, prepareCatalogLabor } from '../../server/proposals/consultations/estimate-labor';
import { prewireAllowance } from '../../server/proposals/consultations/prewire';
import { completeRoutes, verifyPrewire } from '../../server/proposals/consultations/prewire-extraction';

const history = { eligible: 0, matches: [], adjustments: [], accessories: [], notes: [] };
const route = (room: string, n: number, evidence: string): PrewireRoute => ({
  room, evidence, endpoint: 'data', status: 'new', locations: 1, cablesPerLocation: n,
  access: 'unknown', transition: false, cuts: false, path: '',
});
const part = (room: string, name: string, quantity: number, hours: number): DraftLine => ({
  key: room + name, room, name, sku: name, category: '', priceCents: 1500, quantity, laborHoursPerUnit: hours,
  source: 'pricelist', productId: name, model: '', manufacturer: '', note: '', system: '',
  costCents: 900, msrpCents: null, taxable: true, imageUrl: '',
});
function verify(
  transcript: string, rows: PrewireRoute[], lines: DraftLine[] = [], uncited = '', discrepancy = false,
) {
  const src = cleanTranscript(transcript);
  const cites = src.flatMap((s, i) => uncited && s.includes(uncited) ? [] : [i + 1]);
  const requirements = rows.map((r, i) => ({
    role: 'dataWire', state: 'include', room: r.room, cites,
    quantity: i === 0 && discrepancy ? 12 : r.cablesPerLocation,
  }));
  const questions = new Set<string>();
  const extracted = verifyPrewire(rows.map(r => ({ ...r, cites })), src, /private/i, questions, requirements);
  const prewire = completeRoutes(extracted, src, questions);
  const plan: DraftPlan = {
    prewire, rooms: rows.map(r => r.room), lines, title: '', summary: '', scope: '', labor: [],
    assumptions: [], openQuestions: [], finished: true,
  };
  prepareCatalogLabor(plan, transcript);
  const run = () => {
    const tasks = estimateLabor(plan, history, transcript);
    applyCrewCommitments(plan, tasks, transcript);
    return tasks;
  };
  const tasks = run();
  return { prewire, plan, tasks, run, cable: tasks.find(t => t.newRuns) };
}

describe('installer schedule for separately routed stations', () => {
  const stations = [
    route('Bakery', 2, 'We can pull two together to the bakery.'),
    route('Sales', 4, 'Four here on this one pole.'),
    route('Lounge', 3, 'Three next to each other at lounge.'),
  ];
  const walk = 'Ben: We can pull two together to the bakery.\nClient: Sales. Four here on this one pole. ' +
    'Three next to each other at lounge.\nBen: We supply the category six cable and jacks.\n';
  const schedule = 'Ben: First wire to sales, give us an hour, lounge forty-five minutes, through the pipe to bakery forty-five. ' +
    "Three separate ways out. I'm including the ends, numbering and the report in those times. " +
    "Other wires on the same pull are a quarter hour each, through test. That's our total wiring time, three guys together.";
  const text = walk + schedule;

  it('reorders named first pulls and counts only subsequent cables on each route', () => {
    const { cable, plan, run } = verify(text, stations);
    expect(cable).toMatchObject({ newRuns: 9, hours: 4, credit: 0 });
    expect(cable?.basis).toContain('Installer schedule for separate pulls');
    expect(cable?.basis).toContain('6 additional cables at 15 minutes each');
    expect(cable?.basis).not.toContain('Provisional crew hours');
    const w = prewireAllowance(plan, history, text, [], () => {});
    expect(w.byRoom).toEqual(new Map([['bakery', 1], ['lounge', 1.25], ['sales', 1.75]]));
    expect(run()).toMatchObject([{ newRuns: 9, hours: 4, credit: 0 }]);
    expect(plan.labor.map(l => l.key)).toEqual(['task-cable']);
  });

  it('supports a different, explicitly stated increment and a changed number of crew members', () => {
    const t = text.replace('a quarter hour', '20 minutes').replace('three guys', 'two techs');
    const { cable } = verify(t, stations);
    expect(cable).toMatchObject({ newRuns: 9, hours: 4.5 });
    expect(cable?.basis).toContain('20 minutes each');
    expect(cable?.basis).not.toContain('15 minutes');
  });

  it('never uses stock quantity as a multiplier or repeats the covered jack work', () => {
    const stock = part('Store', 'Cat6 cable 1000 ft box', 8, 4);
    const jack = part('Bakery', 'Cat6 data jack', 2, 0.25);
    const { cable } = verify(text, stations, [stock, jack]);
    expect(stock.laborHoursPerUnit).toBe(0);
    expect(cable).toMatchObject({ hours: 3.5, credit: 0.5 });
  });

  it('applies a superseding count to the affected station and keeps the other pulls', () => {
    const revised = 'One there, keep the rest as agreed.';
    const callback = '\nManager: We got shot down on the extra at the bakery. ' + revised +
      '\nBen: One there, got it. The stock stays the same.';
    const actual = verify(text + callback, [route('Bakery', 1, revised), ...stations.slice(1)]);
    expect(actual.cable).toMatchObject({ newRuns: 8, hours: 3.75 });
    expect(verify(text + callback, stations).cable?.basis).not.toEqual(expect.stringContaining('Installer schedule'));
  });

  it.each([
    ['customer estimate', text.replace('Ben: First', 'Client: First')],
    ['ambiguous time', text.replace('lounge forty-five minutes', 'lounge maybe forty-five minutes')],
    ['wrong number of paths', text.replace('Three separate', 'Two separate')],
    ['an unstated station duration', text.replace('bakery forty-five', 'bakery forty')],
    ['length as duration', text.replace('bakery forty-five', 'bakery forty-five feet')],
    ['labor per technician', text.replace('three guys together', 'per person')],
    ['missing testing', text.replace('through test', 'no test')],
    ['duplicate station', text.replace('lounge forty-five minutes', 'sales forty-five minutes')],
    ['unrelated wire', text.replace('category six', 'speaker')],
    ['a different company', text + ' The electrician will pull the cables.'],
    ['withdrawn work', text + ' Skip the sales jacks.'],
    ['a late change', text + ' Now add two cables to sales.'],
    ['alternate quantity', text.replace('Four here', 'Two here')],
    ['hypothetical count', text.replace('Four here', 'Maybe four here')],
  ])('holds the schedule on %s', (_, t) => {
    const result = verify(t, stations);
    expect(result.tasks.some(x => x.basis.includes('Installer schedule'))).toBe(false);
  });

  it('requires independent route citations and the same requirement count', () => {
    expect(verify(text, stations, [], 'First wire').cable).toBeUndefined();
    expect(verify(text, stations, [], '', true).cable).toBeUndefined();
  });
});

describe('a confirmed fishing job followed by a single return after repairs', () => {
  const pair = { ...route('Workroom', 2, 'Two side by side at the counter.'),
    access: 'finished' as const, transition: true, cuts: true, path: 'one plate' };
  const text = 'Ben: There is plaster here. We have to go through another floor. ' +
    "We'll make two openings and fish the lines. Bring the wire from the panel to the same opening and leave it protected. " +
    "Let the contractor patch and paint. Then we'll return once, install the plate, terminate both ends at your panel and test it. " +
    'The other Cat6 comes with the first one.\nManager: Definitely two cables. Two side by side at the counter. Cancel the third one.\n' +
    "Ben: We'll get the cable, both jacks and a plate, handle the cuts, and give you test results.";

  it('counts finished access, a single shared increment and one return, with no charge for repairs', () => {
    const { prewire, run, cable, plan } = verify(text, [pair]);
    expect(prewire).toMatchObject([{ status: 'new', locations: 1, cablesPerLocation: 2, transition: true, cuts: true }]);
    expect(cable).toMatchObject({ newRuns: 2, hours: 1.55 });
    expect(cable?.basis).toContain('0.15 crew h for returning');
    expect(cable?.basis).not.toContain('approved access openings together');
    expect(run()).toMatchObject([{ newRuns: 2, hours: 1.55 }]);
    expect(plan.labor).toHaveLength(1);
  });

  it('credits standalone trim once, without losing the finish already included in the pull', () => {
    const { plan, run } = verify(text, [pair]);
    plan.labor.push({ key: 'separate', room: 'Workroom', hours: 0.4, description: 'Trim visit', note: '' });
    expect(run()).toMatchObject([{ newRuns: 2, hours: 1.4, credit: 0.15 }]);
  });

  it.each([
    ['a spare panel port count', text.replace('two cables', 'two ports')],
    ['a conflicting quantity', text.replace('two cables', 'three cables')],
    ['different locations', text.replace('same opening', 'other opening')],
    ['cancelled pair', text.replace('third one', 'two cables')],
    ['later refusal', text + ' Do not pull either cable.'],
    ['unapproved access', text.replace('handle the cuts', 'check the cuts')],
    ['a different owner', text.replace('Ben: We', 'Contractor: We')],
    ['a single visit', text.replace("Then we'll return once", "Then we'll finish the same day")],
    ['extra wire restored', text + ' Add the third cable.'],
    ['missing room repair step', text.replace('patch and paint', 'check equipment')],
  ])('does not infer the pair from %s', (_, t) => {
    expect(verify(t, [pair]).cable).toBeUndefined();
  });
});
