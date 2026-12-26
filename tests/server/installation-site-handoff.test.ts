import { describe, expect, it } from 'vitest';
import type { DraftPlan, DraftLine, PrewireRoute } from '@shared/schema/consultations';
import { installationScope, type Work } from '../../server/proposals/consultations/installation-scope';
import { siteHandoff } from '../../server/proposals/consultations/installation-site-handoff';

const single = 'pull the third up a chase to the desk';
const double = 'run two separate Cat6 lines for this double';
const newRun = 'We’ll pull a line to the loading bay.';
const prior = 'The spare line at the entry is connected.';
const pair = [
  'Manager: We have a camera over the counter. Please do not move the counter camera.',
  '[00:01:01] Technician: We can see Protect. Your existing UniFi recorder has capacity. There are free PoE ports on the switch. We’ll use two white UniFi G6 Turret cameras, one at the entry and one at the loading bay. We can set both to record like the counter camera.',
  'Manager: Sounds good. ' + prior,
  'Technician: ' + newRun + ' We’ll label it at the switch.',
  'Manager: Can you show both views on the same monitor? I’d like to keep the counter view large.',
  'Technician: I’ll connect the two cameras to your recorder, set up the view and verify playback. You will keep the monitor and all of this equipment.',
  'Manager: Yes. Two cameras inside.',
].join('\n');
const outlets = [
  'Installer: One jack behind the desk and a double below. Three ports we can use on the switch.',
  'Homeowner: Please put the plate behind the cabinet.',
  'Installer: We will ' + double + ' and ' + single + '.',
  'Homeowner: Can you use this box of wire I bought? I have two wall plates, three jacks and the jumpers.',
  'Installer: Those parts match. Plenty of solid Cat6. We’ll use your parts for all three including the jumpers. We’ll finish both ends and test each run to the switch.',
  'Homeowner: Perfect. We’re not getting into any wireless changes then?',
  'Installer: Correct. Leave the Wi-Fi alone. We’ll quote labor only for three runs.',
  'Homeowner: Good.',
].join('\n');
function camera(room: string): Work {
  const line: DraftLine = {
    room,
    quantity: 1,
    productId: 'product',
    source: 'pricelist',
    key: room,
    manufacturer: 'UniFi',
    model: 'G6',
    sku: 'UVC-G6-Turret-W',
    name: 'UniFi G6 Turret',
    priceCents: 12345,
    costCents: 100,
    msrpCents: null,
    note: '',
    category: 'Surveillance',
    system: 'Surveillance',
    laborHoursPerUnit: 1,
    taxable: true,
    imageUrl: '',
  };
  return { room, role: 'camera', units: 1, evidence: '', line, owned: false };
}
function route(room: string, evidence: string, cablesPerLocation = 1): PrewireRoute {
  return {
    room,
    evidence,
    cablesPerLocation,
    status: 'new',
    endpoint: 'data',
    locations: 1,
    path: '',
    access: 'unknown',
    transition: false,
    cuts: false,
  };
}
function scenario(type: 'data' | 'camera') {
  const data = type === 'data';
  const jobs = data ? [] : [camera('Entry'), camera('Loading bay')];
  const prewire: PrewireRoute[] = data
    ? [route('Office desk', single), route('Cabinet', double, 2)]
    : [
        { ...route('Entry', prior), endpoint: 'camera', status: 'reuse' },
        { ...route('Loading bay', newRun), endpoint: 'camera' },
      ];
  const plan: DraftPlan = {
    prewire,
    title: '',
    summary: '',
    scope: '',
    lines: jobs.map((j) => j.line),
    openQuestions: [],
    rooms: prewire.map((r) => r.room),
    labor: [],
    assumptions: [],
    finished: false,
  };
  return {
    plan,
    jobs,
    prewire,
    text: data ? outlets : pair,
    tasks: [{ hours: 1, newRuns: data ? 3 : 1, provisionalRuns: 0, basis: '' }],
  };
}
function copy(s: ReturnType<typeof scenario>) {
  const seen = structuredClone(s);
  const paragraphs: string[] = [];
  siteHandoff(s.plan, s.jobs, s.text, s.tasks, (_, t) => paragraphs.push(t));
  expect(s).toEqual(seen);
  expect(new Set(paragraphs).size).toBe(paragraphs.length);
  return paragraphs.join(' ');
}
describe('verified handoff for a pair added to a retained camera system', () => {
  it('describes recording and playback separately from the requested monitor layout', () => {
    const s = scenario('camera');
    expect(copy(s)).toMatch(
      /indoor cameras.*existing powered switch.*Protect recorder.*recording settings.*playback.*stays in place.*both views.*check whether.*larger/,
    );
    s.text = pair.replace('Can you show both views on the same monitor?', 'Great.');
    expect(copy(s)).toContain('playback');
    expect(copy(s)).not.toContain('monitor');
    s.text = pair.replace('I’d like to keep the counter view large.', '');
    expect(copy(s)).not.toContain('larger');
  });
  it.each([
    ['Sounds good.', 'Maybe sometime.'],
    ['Manager: Yes.', 'Manager: Can I think about it?'],
    ['Manager: Yes.', 'Technician: Yes.'],
    ['I’ll connect', 'If possible I’ll connect'],
    ['I’ll connect', 'Off the record, I’ll connect'],
    ['and verify playback', 'and review the estimate'],
    ['free PoE ports', 'disabled PoE ports'],
    ['will keep the monitor', 'will remove the monitor'],
    ['Two cameras inside.', 'Two cameras inside. Replace the switch.'],
    ['Two cameras inside.', 'Two cameras inside. Do not change the recording settings.'],
    ['Two cameras inside.', 'Two cameras inside. Skip playback.'],
    ['Two cameras inside.', 'Two cameras inside. Wait on the monitor.'],
    ['We can see Protect.', 'We will protect the floor.'],
    ['Two cameras inside.', 'Two cameras inside. Use different settings.'],
    ['Two cameras inside.', 'Two cameras inside. Move the counter camera.'],
  ])('holds a disputed addition (%#)', (from, to) =>
    expect(copy({ ...scenario('camera'), text: pair.replace(from, to) })).toBe(''),
  );
  it('requires both paid cameras at the agreed locations and leaves a separate training service alone', () => {
    const s = scenario('camera');
    s.jobs[0].line.priceCents = 0;
    expect(copy(s)).toBe('');
    s.jobs[0].line.priceCents = 100;
    s.jobs[1].line.laborHoursPerUnit = 0;
    expect(copy(s)).toBe('');
    s.jobs[1].line.laborHoursPerUnit = 1;
    s.prewire[0].room = 'Atrium';
    expect(copy(s)).toBe('');
    s.prewire[0].room = 'Entry';
    s.plan.labor.push({ key: 'task-camera-training', description: '', hours: 1, note: '', room: '' });
    expect(copy(s)).toBe('');
  });
});
describe('owner-supplied fittings for a labor-only install', () => {
  it('ties the single and double plates to their routes and uses retained patch leads', () => {
    const s = scenario('data');
    expect(copy(s)).toMatch(
      /single wall plate behind the desk.*double wall plate behind the cabinet.*jacks and patch leads.*existing switch.*Wi-Fi settings will stay/,
    );
    s.prewire.reverse();
    expect(copy(s)).toContain('single wall plate behind the desk');
    s.text += '\nHomeowner: We are changing Wi-Fi after all.';
    expect(copy(s)).not.toContain('Wi-Fi');
  });
  it('rejects swapped quantities and missing evidence for the approved pair', () => {
    const s = scenario('data');
    s.prewire[0].cablesPerLocation = 2;
    s.prewire[1].cablesPerLocation = 1;
    expect(copy(s)).toBe('');
    s.prewire[0].cablesPerLocation = 1;
    s.prewire[1].cablesPerLocation = 2;
    s.prewire[1].evidence = 'the jumpers.';
    expect(copy(s)).toBe('');
  });
  it.each([
    ['three jacks', 'two jacks'],
    ['two wall plates', 'a wall plate'],
    ['parts match', 'parts might match'],
    ['including the jumpers', 'excluding the jumpers'],
    ['labor only for three runs', 'labor only for two runs'],
    ['Three ports we can use', 'One port we can use'],
    ['test each run to the switch', 'cap the wires'],
    ['Homeowner: Perfect.', 'Homeowner: Probably.'],
    ['Homeowner: Good.', 'Homeowner: The switch is damaged.'],
  ])('requires a complete agreed kit and confirmed handback (%#)', (from, to) =>
    expect(copy({ ...scenario('data'), text: outlets.replace(from, to) })).toBe(''),
  );
});
describe.each(['data', 'camera'] as const)('unpriced, held, mismatched or reversed %s work', (type) => {
  it('includes the technical handoff once within the finished customer scope', () => {
    const s = scenario(type);
    const expected = type === 'data' ? 'existing switch' : 'UniFi Protect recorder';
    installationScope(s.plan, s.text, s.tasks);
    expect(s.plan.scope.split(expected)).toHaveLength(2);
    expect(s.plan.scope).not.toMatch(/hour|\$|schedule|test report|password/i);
    expect(s.plan.labor).toEqual([]);
  });
  it('requires one confirmed budget matching all runs', () => {
    for (const t of [
      { hours: 0 },
      { hours: Infinity },
      { newRuns: 2 },
      { provisionalRuns: 1 },
      { basis: 'held for review' },
    ]) {
      const s = scenario(type);
      Object.assign(s.tasks[0], t);
      expect(copy(s)).toBe('');
    }
    for (const change of [
      { provisional: true },
      { status: 'unknown' },
      { access: 'blocked' },
      { locations: 3 },
      { cablesPerLocation: 4 },
      { evidence: 'Never spoken on the visit.' },
    ]) {
      const s = scenario(type);
      Object.assign(s.prewire[1], change);
      expect(copy(s)).toBe('');
    }
  });
  it('avoids quoting the transcript and respects withdrawals', () => {
    const s = scenario(type);
    s.text += '\nClient: Password is Secret123. Quote $610 for Thursday.';
    expect(copy(s)).not.toMatch(/secret|123|password|quote|\$|610|thursday/i);
    s.text += '\nClient: Scratch that.';
    expect(copy(s)).toBe('');
  });
});
