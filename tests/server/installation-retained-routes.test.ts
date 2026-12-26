import { describe, it, expect } from 'vitest';
import type { DraftPlan, DraftLine } from '@shared/schema/consultations';
import { estimateLabor } from '../../server/proposals/consultations/estimate-labor';
import { retainedRoutingLabor } from '../../server/proposals/consultations/installation-retained-routes';
import { retainedAudioDetails, sourcePlayback } from '../../server/proposals/consultations/installation-retained-audio';
import type { Work } from '../../server/proposals/consultations/installation-scope';

function line(name: string, room = 'Reading Nook', quantity = 2): DraftLine {
  return {
    key: name + room,
    source: 'catalog',
    productId: name,
    name,
    manufacturer: 'Example',
    model: name,
    sku: name,
    category: 'Audio',
    quantity,
    room,
    system: 'Music',
    note: '',
    priceCents: 25_000,
    costCents: 15_000,
    msrpCents: null,
    laborHoursPerUnit: 0.5,
    taxable: true,
    imageUrl: '',
  };
}
const evidence = 'We have two existing speaker leads in the reading nook.';
const transcript = [
  'Owner: ' + evidence,
  'Pro: The attic is open and there is enough slack in both coils.',
  "Pro: We'll move both wires in the reading nook around the beam.",
  "Pro: We'll label the wires first. We will check the template and get your approval. Keep the original covers in place.",
].join('\n');
const scope =
  'Move the two existing leads in the reading nook from the attic. Check the template and obtain approval. Label the wires and keep the covers.';
function draft(): DraftPlan {
  return {
    title: 'Small speaker job',
    summary: 'Music',
    scope,
    assumptions: [],
    rooms: ['Reading Nook'],
    lines: [line('In-Ceiling Speaker')],
    labor: [],
    openQuestions: [],
    finished: false,
    prewire: [
      {
        room: 'Reading Nook',
        endpoint: 'speaker',
        status: 'reuse',
        locations: 2,
        cablesPerLocation: 1,
        access: 'unknown',
        transition: false,
        cuts: false,
        path: '',
        evidence,
      },
    ],
  };
}
describe('moving retained speaker leads', () => {
  it('only budgets the extra handling and never purchases stock or a new home run', () => {
    const p = draft();
    const result = retainedRoutingLabor(p, transcript, scope);
    expect(result).toMatchObject([{ key: 'retained-routing', target: 0.5, room: 'Reading Nook' }]);
    expect(p.lines).toHaveLength(1);
    expect(p.labor).toEqual([]);
    expect(result[0].credit.test('Tracing the two speaker leads')).toBe(true);
    expect(result[0].credit.test('Install study speakers')).toBe(false);
  });
  it('honors manual time in the same room and does not duplicate a task on repeat', () => {
    const p = draft();
    p.labor.push({
      key: 'manual',
      description: 'Redirect speaker wiring',
      room: 'Reading Nook',
      hours: 0.25,
      note: '',
    });
    const history = { eligible: 0 } as Parameters<typeof estimateLabor>[1];
    for (let pass = 0; pass < 2; pass++) {
      estimateLabor(p, history, transcript, scope);
      expect(p.labor.filter((l) => l.key === 'task-retained-routing')).toMatchObject([{ hours: 0.25 }]);
    }
  });
  it.each([
    'Do not move the speaker wires.',
    'Our electrician will relocate the two leads.',
    'We will do that ourselves.',
    'Cancel the rerouting.',
    'Leave them in place.',
    'Forget that.',
    'Hold off on moving the wires.',
    'The attic is inaccessible.',
    'We are not going to move the speakers.',
    'The leads are damaged.',
    'Never mind.',
    'Skip the attic.',
    'The contractor is handling the wires.',
  ])('does not override %s', (veto) => {
    expect(retainedRoutingLabor(draft(), transcript + '\nOwner: ' + veto, scope)).toEqual([]);
  });
  it('requires an exact retained pair, a scoped move, source proof and the correct room', () => {
    for (const mutate of [
      (p: DraftPlan) => (p.lines[0].quantity = 1),
      (p: DraftPlan) => (p.lines[0].note = 'Deferred'),
      (p: DraftPlan) => (p.lines[0].room = 'Front'),
      (p: DraftPlan) => p.lines.push(line('Other ceiling speakers', 'Hall')),
      (p: DraftPlan) => (p.prewire![0].locations = null),
      (p: DraftPlan) => (p.prewire![0].status = 'new'),
      (p: DraftPlan) => (p.prewire![0].evidence = 'Unverified'),
      (p: DraftPlan) => p.prewire!.push({ ...p.prewire![0] }),
    ]) {
      const p = draft();
      mutate(p);
      expect(retainedRoutingLabor(p, transcript, scope)).toEqual([]);
    }
    for (const part of ['attic', 'slack in both coils', "We'll move", 'in the reading nook around'])
      expect(retainedRoutingLabor(draft(), transcript.replace(part, '...'), scope)).toEqual([]);
    expect(retainedRoutingLabor(draft(), transcript, scope, ['Reading Nook'])).toEqual([]);
    for (const proposed of [
      'Just test the speakers.',
      scope.replace('Move', 'Maybe move'),
      scope.replace('leads', 'HDMI leads'),
      scope.replace('reading nook', 'hall'),
    ])
      expect(retainedRoutingLabor(draft(), transcript, proposed)).toEqual([]);
  });
});
const inputs = { room: 'Reading Nook', manual: true, lesson: true, turntable: true, cd: true };
const work = (name: string, role: Work['role'], units = 2): Work => ({
  line: line(name),
  role,
  units,
  room: 'Reading Nook',
  owned: false,
  evidence: '',
});
const jobs = [work('In-Ceiling Speaker', 'speaker'), work('Sonos Amp', 'amp'), work('Outdoor Speakers', 'speaker')];
const conversation =
  transcript +
  "\nPro: We'll name one input Records and one CDs. I'll have you each use your own phone. With the brackets that come with them we'll go through the wrap into wood and seal it. Let's set a limit out here. Walk over to the fence to check.";
const proposed =
  scope +
  ' Name the inputs Records and CDs. Fasten through the wrap into wood. Seal the openings. Set a volume limit with a test at the fence.';
function copy(t = conversation, source = proposed, services = true, hold = false) {
  const text: string[] = [];
  retainedAudioDetails(
    jobs,
    (_, s) => text.push(s),
    () => services,
    inputs,
    t,
    source,
    hold,
  );
  return text.join(' ');
}
describe('approved installation and handover details', () => {
  it('keeps the promised tests, mounting details, inputs and settings in controlled language', () => {
    const text = copy();
    for (const words of [
      'existing speaker wires',
      'approval before cutting',
      'original covers',
      'CD player',
      '“Records”',
      'off on both',
      'seal the openings',
      'at the fence',
    ])
      expect(text).toContain(words);
    expect(sourcePlayback(inputs, conversation, () => true)).toContain('your own phones');
  });
  it('does not claim an unpaid move, input task, lesson, pending amplifier or declined setting', () => {
    const none = copy(conversation, proposed, false);
    expect(none).not.toMatch(/coiled|CD player|fence/);
    expect(copy(conversation, proposed, true, true)).not.toMatch(/CD player|fence/);
    expect(copy(conversation + ' Skip the volume limit.')).not.toContain('at the fence');
    expect(copy(conversation + ' Remove the names.')).not.toContain('“Records”');
    expect(copy(conversation, '')).not.toMatch(/approval|original covers|“Records”|fence|seal the openings/);
    expect(sourcePlayback({ ...inputs, lesson: false }, conversation, () => true)).toBeUndefined();
    expect(sourcePlayback(inputs, conversation, () => false)).toBeUndefined();
    expect(sourcePlayback(inputs, conversation + ' Only one phone.', () => true)).not.toContain('own phones');
  });
});
