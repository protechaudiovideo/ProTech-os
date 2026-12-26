import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { retainedVisit } from '../../server/proposals/consultations/installation-retained-visit';

const route = (room: string, endpoint: PrewireRoute['endpoint'], evidence: string): PrewireRoute => ({
  room,
  endpoint,
  evidence,
  status: 'unknown',
  path: '',
  locations: null,
  cablesPerLocation: null,
  access: 'unknown',
  cuts: false,
  transition: false,
});
const base = (): DraftPlan => ({
  title: '',
  summary: '',
  scope: '',
  rooms: [],
  lines: [],
  labor: [],
  prewire: [],
  openQuestions: [],
  finished: false,
  assumptions: [],
});
const mount: DraftLine = {
  key: 'new-bracket',
  name: 'Sanus 4D Premium Tilt TV Mount',
  manufacturer: 'Sanus',
  model: 'Advanced Tilt 4D',
  room: 'Family lounge',
  quantity: 1,
  sku: 'SAN-VDLT17-B1',
  source: 'pricelist',
  productId: 'active-mount',
  category: 'TV mounts',
  system: 'Video',
  note: '',
  priceCents: 24000,
  costCents: 13000,
  msrpCents: null,
  laborHoursPerUnit: 1,
  taxable: true,
  imageUrl: '',
};
const pair = (): DraftPlan => ({
  ...base(),
  title: 'Video installation',
  scope: 'Family lounge\nPrepare the display mounting hardware.',
  rooms: [mount.room],
  lines: [{ ...mount }],
  prewire: [
    {
      ...route(mount.room, 'display', 'Reuse the power and HDMI cable.'),
      status: 'reuse',
      locations: 1,
      cablesPerLocation: 1,
    },
  ],
  openQuestions: ['Design review · Verify mounting clearance.'],
});
const screens = [
  '[00:10] Client: We have to hang this television. It is a 65-inch Sony. We bought it ourselves.',
  '[00:20] Installer: You have an Apple TV. There is backing across this wall. We can review the height before drilling. I suggest a Sanus 4D premium tilt.',
  '[00:30] Client: Yes please. Keep the Apple TV box and remote.',
  '[00:40] Client: This next one is in the study.',
  '[00:45] Installer: I see a 50-inch screen. Is the bracket for that one?',
  '[00:48] Client: Yes. The TCL and the bracket used to be across from here. We have all the hardware. The outlet is right there.',
  '[00:55] Installer: We still have the rails. We can attach the wall plate to the new wall into the studs, confirm it locks, and use Wi-Fi.',
  '[00:58] Client: Yes.',
  '[01:05] Installer: We budget crew time in the family lounge and in the study. Get the Apple TV remote going. Test the apps. Reuse the power and HDMI cable.',
  '[01:12] Client: Sounds good.',
].join('\n');

const speakers = 'Existing binding posts at both ends of the couch are labeled.';
const screen = 'The existing cable is attached to eARC.';
const audio = (): DraftPlan => ({
  ...base(),
  title: 'Projection suite surround sound',
  summary: 'Set up a supplied 5.1 sound system and provide a guide.',
  scope:
    'Connect the speakers, existing Yamaha receiver, disc player and eARC link. Calibrate the sound. Leave a photo guide and demonstrate playback.',
  prewire: [
    route('Projection suite – Surrounds', 'speaker', speakers),
    route('Projection suite – Display', 'display', screen),
  ],
});
const system = [
  'Project walk in the projection suite.',
  'Manager: The screen stays here. We have the stands and the speaker leads ready. I put the speaker cables in the floor box.',
  'ProTech: Front pair, center and a pair of surrounds. There is a powered subwoofer and a Yamaha receiver.',
  'ProTech: ' + speakers + ' ' + screen + ' There is an outlet by the couch.',
  'Manager: That disc player is ours. Could we have a photo guide?',
  "ProTech: We'll connect your player to the receiver and check the apps. We will run the microphone for distances and levels. We will listen for clear dialogue. We will practice switching with both of you.",
  "Manager: Labor only. We'll provide all materials and parts.",
  'ProTech: They confirmed 5.1, no ceiling additions. This is their equipment. Stands are assembled. The calibration and guide are included. We will show both people how to use it. Leave the display untouched.',
].join('\n');

it.each([
  ['displayPair', pair, screens],
  ['surround', audio, system],
] as const)(
  'checks the %s visit without pricing work, mutating the plan or printing private details',
  (kind, make, source) => {
    const plan = make();
    const snapshot = structuredClone(plan);
    const result = retainedVisit(plan, source);
    expect(result?.kind).toBe(kind);
    expect(plan).toEqual(snapshot);
    expect(result?.workRoutes.every((r) => r.status === 'reuse')).toBe(true);
    expect(result?.workRoutes[0]).not.toBe(plan.prewire?.[0]);
    expect(result?.scope).not.toMatch(
      /labor|crew hours?|wholesale|cost|price|margin|VN-|vdl|approval pending|charging|internal/i,
    );
    if (kind === 'displayPair') {
      expect(result?.scope).toMatch(
        /Family Lounge[\s\S]*65-inch Sony[\s\S]*Apple TV[\s\S]*Study[\s\S]*50-inch TCL[\s\S]*apps/,
      );
      expect(result?.scope).toMatch(/existing bracket/);
      expect(plan.openQuestions).toHaveLength(1);
    } else {
      expect(result?.scope).toMatch(
        /Projection Suite[\s\S]*Yamaha receiver[\s\S]*disc player[\s\S]*eARC[\s\S]*calibrate[\s\S]*photo guide[\s\S]*both staff/,
      );
    }
    plan.prewire = result!.workRoutes;
    plan.labor.push({
      key: 'task-retained-visit',
      description: 'Installation and setup of existing equipment',
      hours: 4.25,
      room: result!.room,
      note: '',
    });
    expect(retainedVisit(plan, source)).toEqual(result);
    expect(
      retainedVisit({ ...plan, title: result!.title, summary: result!.summary, scope: result!.scope }, source),
    ).toEqual(result);
    plan.labor[0].room = 'Unrelated area';
    expect(retainedVisit(plan, source)).toBeUndefined();
    plan.labor[0].room = result!.room;
    plan.labor[0].key = 'manual';
    expect(retainedVisit(plan, source)).toBeUndefined();
  },
);

it('requires the one approved product and a creditable single mount', () => {
  for (const value of [
    { quantity: 2 },
    { room: 'Study' },
    { name: 'Sanus Full Motion Mount' },
    { sku: 'UNKNOWN' },
    { manufacturer: 'Other' },
    { priceCents: 0 },
    { clientSupplied: true as const },
  ]) {
    const plan = pair();
    plan.lines[0] = { ...mount, ...value };
    expect(retainedVisit(plan, screens)).toBeUndefined();
  }
  const plan = pair();
  plan.lines.push({ ...mount });
  expect(retainedVisit(plan, screens)).toBeUndefined();
});
it.each([
  screens.replace('65-inch Sony', 'Sony'),
  screens.replace('Sony', 'soundbar'),
  screens.replace('We bought it ourselves.', 'This could be a new item.'),
  screens.replace('Yes please.', "Don't do the mount."),
  screens.replace('Yes please.', 'Maybe.'),
  screens.replace('Apple TV box and remote', 'cable box'),
  screens.replace('Get the Apple TV remote', 'Ignore the remote'),
  screens.replace('Test the apps.', ''),
  screens.replace('backing', 'no backing'),
  screens.replace('Sanus 4D premium tilt', 'Sanus full motion'),
  screens.replace('TCL', 'unidentified set'),
  screens.replace('the bracket used to be', 'a bracket could go'),
  screens.replace('all the hardware', 'some parts'),
  screens.replace('the rails', 'damaged rails'),
  screens.replace('the studs', 'the hollow wall'),
  screens.replace('the study.', 'the sewing studio.'),
  screens.replace('We budget', 'Is there another room? We budget') + '\nClient: Actually forget the study.',
  screens + '\nClient: Cancel the mounting.',
  screens + '\nClient: Please hold the study for later.',
  screens + "\nClient: That bracket isn't going to fit.",
  screens + '\nClient: We already have another installer.',
  screens.replace(
    'There is backing across this wall.',
    'There is backing across this wall. We need to move the power.',
  ),
  screens + '\nClient: We will do it ourselves.',
  screens + '\nInstaller: Add a soundbar.',
  screens + '\nInstaller: Pull new cable.',
  screens + '\nClient: We also need a third screen.',
])('holds reversed, conflicting or unverified multi-room installation evidence (%#)', (source) => {
  expect(retainedVisit(pair(), source)).toBeUndefined();
});

it.each([
  system.replace('projection suite', 'outdoor patio'),
  system.replace('5.1', '7.1'),
  system.replace('no ceiling additions', 'add ceiling channels'),
  system.replace('Yamaha', 'Marantz'),
  system.replace('Yamaha receiver', 'receiver'),
  system.replace('powered subwoofer', 'passive bass module'),
  system.replace('The screen stays here.', 'We need a new screen.'),
  system.replace('disc player is ours', 'disc player is for sale'),
  system.replace('photo guide', 'verbal overview'),
  system.replace('microphone', 'manual method'),
  system.replace('Labor only.', 'Parts and labor.'),
  system.replace("We'll provide all materials and parts.", 'You will supply everything.'),
  system.replace('Stands are assembled.', 'Stands are not assembled.'),
  system.replace('both people', 'one visitor'),
  system.replace('calibration and guide', 'setup'),
  system.replace('labeled', 'unusable'),
  system.replace(screen, 'There is no return path.'),
  system + '\nManager: Actually, skip calibration and the guide.',
  system + '\nManager: We are adding another room.',
  system + '\nManager: No longer required.',
  system + '\nProTech: We will provide the cables.',
  system.replace('Leave the display untouched.', 'Leave the display untouched. We will remove the borrowed speaker.'),
  system.replace('Leave the display untouched.', 'Leave the display untouched. We will supply extra parts.'),
  system + '\nProTech: Replace the television and add new ceiling speakers.',
])('holds changed, incomplete or unapproved surround work (%#)', (source) => {
  expect(retainedVisit(audio(), source)).toBeUndefined();
});

it('checks both original route statements and never sells equipment from a labor-only request', () => {
  for (const change of [
    { room: 'Other space' },
    { status: 'new' as const },
    { status: 'others' as const },
    { cuts: true },
    { transition: true },
    { path: 'Above ceiling' },
    { locations: 7 },
    { evidence: 'No such evidence' },
    { provisional: true },
  ]) {
    const plan = audio();
    Object.assign(plan.prewire![0], change);
    expect(retainedVisit(plan, system)).toBeUndefined();
  }
  for (const extra of [
    { rooms: ['Different building'] },
    { lines: [mount] },
    { prewire: [] },
    { laborOption: { room: 'Pavilion', hours: 1 } },
    {
      labor: [
        {
          key: 'task-retained-visit',
          description: 'Installation and setup of existing equipment',
          hours: 0,
          room: '',
          note: '',
        },
      ],
    },
    { openQuestions: ['Confirm duplicate work on this invoice.'] },
    { pendingProducts: [{ name: 'Speaker cable', query: 'speaker leads', status: 'needs_match' as const }] },
  ])
    expect(retainedVisit({ ...audio(), ...extra }, system)).toBeUndefined();
});
it.each([
  'Add two ceiling speakers.',
  'Supply all cables.',
  'Install a new screen.',
  'Include a 7.1 receiver.',
  'Supply an additional subwoofer.',
  'Charge for extra cable.',
  'Install cameras.',
  'Fit a full-motion bracket and mount the TV.',
])('rejects unsupported model promises (%#)', (promise) => {
  const plan = audio();
  plan.scope += ' ' + promise;
  expect(retainedVisit(plan, system)).toBeUndefined();
});
it('honors the final decision on an optional third room without extending the scope', () => {
  const extra =
    'Installer: We could also look at the video setup in the loft library.\nClient: Maybe another TV in the loft library too.\n';
  const confirmation = 'Installer: We budget';
  const include = (change: string) => screens.replace(confirmation, extra + change + '\n' + confirmation);
  const approved = retainedVisit(pair(), include('Client: Drop the loft library. Keep both original rooms.'));
  expect(approved?.kind).toBe('displayPair');
  expect(approved?.scope).not.toMatch(/loft|library/i);
  for (const change of [
    'Client: Go ahead with the loft library.',
    'Client: Drop the study. Keep both other rooms.',
    'Client: Drop the loft library. We do not want you doing the other two.',
    'Client: Drop the loft library. Actually do that one too. Keep both original rooms.',
    'Client: Drop the loft library. Keep the study only.',
    'Client: Drop the loft library. Keep both rooms.\nClient: Actually, add that third one.',
  ])
    expect(retainedVisit(pair(), include(change))).toBeUndefined();
});
it.each([
  'Add a second tilt bracket.',
  'We will supply a new mount in the study.',
  'Use the family lounge bracket again.',
  'Install a new Sony television in the study.',
  'Replace the TV with an LG unit.',
  'Price a separate visit.',
  'Add a soundbar.',
  'Install a 75-inch display.',
  'Add two ceiling speakers.',
  'Run new wiring.',
])('does not inherit model additions or misassigned work on a two-display visit (%#)', (promise) => {
  const plan = pair();
  plan.scope += ' ' + promise;
  expect(retainedVisit(plan, screens)).toBeUndefined();
});
it.each([
  'Remove the borrowed speaker.',
  'Buy a streaming box.',
  'Install a new DVD player.',
  'Replace the 5.1 system with an Atmos system.',
  'Add extra speakers and a new wall plate.',
  'Supply an amplifier.',
  'Provide additional parts.',
  'Include a paid materials allowance.',
])('does not silently extend supplied work from a generated scope (%#)', (promise) => {
  const plan = audio();
  plan.scope += ' ' + promise;
  expect(retainedVisit(plan, system)).toBeUndefined();
});
it('requires one traceable location for the retained system independently of the generated scope', () => {
  const plan = audio();
  plan.prewire![1].room = 'Ballroom – TV';
  expect(retainedVisit(plan, system)).toBeUndefined();
  plan.prewire![1].room = 'Projection suite – power panel';
  expect(retainedVisit(plan, system)).toBeUndefined();
  plan.prewire![1].room = 'Projection suite – TV';
  expect(retainedVisit(plan, system)).toMatchObject({ room: 'Projection Suite', kind: 'surround' });
});
it('accepts an existing screen size in spoken words and no extra installation for a withdrawn room', () => {
  const result = retainedVisit(
    pair(),
    screens.replace('65-inch Sony', 'seventy-seven inch Samsung').replace('50-inch', 'forty-eight inch'),
  );
  expect(result?.scope).toMatch(/77-inch Samsung[\s\S]*48-inch TCL/);
  expect(result?.scope).not.toMatch(/65-inch|50-inch|Sony/);
});
