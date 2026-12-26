import { describe, expect, it } from 'vitest';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { installationScope, type Work } from '../../server/proposals/consultations/installation-scope';
import { visitHandoff } from '../../server/proposals/consultations/installation-visit-handoff';
import { suppliedCableHandoff } from '../../server/proposals/consultations/installation-site-handoff';

const route = (
  endpoint: PrewireRoute['endpoint'],
  room: string,
  evidence: string,
  cablesPerLocation = 1,
): PrewireRoute => ({
  endpoint,
  room,
  evidence,
  locations: 1,
  cablesPerLocation,
  status: 'reuse',
  access: 'open',
  path: '',
  cuts: false,
  transition: false,
});
const tilt = 'I’ll bring a low-profile tilt mount.';
const leads = 'Two HDMI cables are through the wall.';
const tv = [
  'Installer: ' + tilt,
  'Owner: We got it delivered. ' + leads + ' Leave the soundbar on the cabinet.',
  'Installer: We’ll use what you have. I’ll reconnect your Apple TV and use audio return for the soundbar. We’ll check sound from the Apple TV and TV apps.',
  'Owner: Can you show me how to switch back to the Apple TV?',
  'Installer: Absolutely. Allow two hours total. It’s just me. That includes mounting the television and showing you the controls.',
  'Owner: Sounds good.',
].join('\n');
const receiver = 'One new receiver for this room.';
const wires = 'The cables are labeled.';
const theater = [
  'Installer: ' +
    receiver +
    ' ' +
    wires +
    ' I’ll supply one for your 5.1 system. Five speakers and a powered subwoofer.',
  'Installer: Do you use the cable box and Blu-ray player?',
  'Owner: Yes.',
  'Installer: I’ll set up HDMI control for power and volume with your remote. We’ll reconnect both sources and your speakers, run calibration with the microphone and test both sources.',
  'Installer: Allow two hours with both of us to install the receiver and tune the room. Then I’ll stay by myself another half hour to walk you through it.',
  'Owner: Sounds good. I want to start a disc and go back to regular TV.',
  'Installer: Exactly. I’ll hand you the controls.',
].join('\n');
const amp = 'I’ll supply a Sonos Amp and connect that cable and the existing speaker wires.';
const pair = 'We got sound from both with the same wires.';
const cord = 'Is this network cord connected to the router?';
const patio = [
  'Owner: ' + pair + ' It sits on a shelf in the office.',
  'Installer: You’re using the current Sonos app. ' + cord,
  'Owner: Yes. I tested it on my laptop and it worked.',
  'Installer: ' + amp + ' We’ll add Deck to your system and check the sound outside and volume on your phone.',
  'Installer: I’ll show you how to play separately and group it with the study.',
  'Owner: Go ahead and order the amp and do the swap.',
].join('\n');

function run(role: 'mount' | 'receiver' | 'amp', text: string, paid = true) {
  const [name, evidence, reading, routes, hours] =
    role === 'mount'
      ? (['Tilt TV Mount', tilt, 'Apple TV and soundbar', [route('display', 'Office', leads, 2)], 1] as const)
      : role === 'receiver'
        ? (['Surround receiver', receiver, '5.1 receiver', [route('speaker', 'Office', wires)], 1.5] as const)
        : ([
            'Sonos Amp',
            amp,
            'Replace failed Sonos Amp',
            [{ ...route('speaker', 'Deck', pair), locations: 2 }, route('data', 'Office', cord)],
            0,
          ] as const);
  const line: DraftPlan['lines'][number] = {
    name,
    room: 'Office',
    priceCents: 25000,
    key: 'item',
    quantity: 1,
    note: '',
    productId: 'abc',
    laborHoursPerUnit: paid ? 1 : 0,
    source: 'catalog',
    sku: 'sample',
    manufacturer: '',
    model: '',
    category: '',
    system: '',
    costCents: 0,
    msrpCents: null,
    taxable: true,
    imageUrl: '',
  };
  const job: Work = { role, room: 'Office', line, evidence, owned: false, units: 1 };
  const labor = hours
    ? [{ key: 'task-crew-total', hours, room: '', note: '', description: 'Additional installation and setup' }]
    : [];
  const plan: DraftPlan = {
    lines: [line],
    labor,
    prewire: [...routes],
    title: '',
    summary: '',
    scope: '',
    rooms: ['Office'],
    assumptions: [],
    openQuestions: [],
    finished: false,
  };
  const before = structuredClone(plan);
  const copy = visitHandoff(
    plan,
    [job],
    labor.map((t) => ({ task: t.description, hours: t.hours, credit: 1, basis: 'Agreed on site.' })),
    text,
    reading,
  );
  expect(plan).toEqual(before);
  expect(copy?.scope ?? '').not.toMatch(/hours?|minutes?|technician|installer|crew|private|password|cost|margin/i);
  if (role === 'amp') {
    const result = installationScope(plan, text, [], [{ lineKey: line.key, quote: evidence }], reading);
    expect(result).toBe(copy ? 'verified-amp-reuse' : undefined);
    expect(plan).not.toHaveProperty('verifiedAmpReuse');
    expect(JSON.stringify(plan)).not.toContain('verified-amp-reuse');
    if (copy) expect(plan.scope).toEqual(copy.scope);
  }
  return copy?.scope;
}

describe('equipment visits with retained components', () => {
  it('requires approved input instruction and the actual pair of retained leads', () => {
    expect(run('mount', tv)).toMatch(/two in-wall HDMI.*audio return[\s\S]*Apple TV input/);
    expect(run('mount', tv.replace('Absolutely.', 'Maybe.'))).toBeUndefined();
    expect(run('mount', tv, false)).toBeUndefined();
  });
  it('requires separate paid practice for the receiver and both existing sources', () => {
    expect(run('receiver', theater)).toMatch(/powered subwoofer.*Blu-ray[\s\S]*hands-on lesson/);
    expect(run('receiver', theater.replace('Owner: Yes.', 'Owner: Maybe.'))).toBeUndefined();
    expect(run('receiver', theater + '\nOwner: No lesson.')).toBeUndefined();
  });
  it('limits the accepted amp swap to product labor, verified hookup and the existing system', () => {
    expect(run('amp', patio)).toMatch(/Ethernet cable[\s\S]*independently[\s\S]*group/);
    expect(run('amp', patio.replace('Yes.', 'Not sure.'))).toBeUndefined();
    expect(run('amp', patio, false)).toBeUndefined();
    expect(run('amp', patio + '\nOwner: Cancel the swap.')).toBeUndefined();
    expect(run('amp', patio + '\nOwner: Both speakers are broken.')).toBeUndefined();
  });
});

it('requires matching paid and witnessed pulls and material ownership before naming the outlets', () => {
  const prewire = [
    route('data', 'Office', 'Both jacks together by the printer.', 2),
    route('data', 'Den', 'Two cables into the same plate.', 2),
    route('data', 'Upstairs Landing', 'Finish in a jack at the ceiling.'),
    route('data', 'Kitchen', 'One data outlet beside the desk.'),
  ].map((r) => ({ ...r, status: 'new' as const }));
  const text = [
    'Owner: I have Cat6. ' + prewire.map((r) => r.evidence).join(' '),
    'Installer: That brings us to six cables coming back to your panel. We’ll secure them, finish both ends, label each end to match and test the wire map on every cable.',
    'Owner: I’m supplying all materials. Please quote just the labor.',
    'Installer: We’ll use your supplies for everything.',
    'Owner: Go ahead with those six.',
  ].join('\n');
  const plan: DraftPlan = {
    lines: [],
    labor: [{ key: 'task-cable', description: 'Wiring', hours: 4, note: '', room: '' }],
    prewire,
    title: '',
    scope: '',
    summary: '',
    rooms: [],
    assumptions: [],
    openQuestions: [],
    finished: false,
  };
  const test = (n: number) => suppliedCableHandoff(plan, text, [{ hours: 4, newRuns: n }]);
  expect(test(6)?.scope).toMatch(/6 Cat6 cables.*office.*den.*ceiling jack.*kitchen/i);
  expect(test(2)).toBeUndefined();
  prewire[0].cablesPerLocation = null;
  expect(test(6)).toBeUndefined();
});
