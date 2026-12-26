import { describe, expect, it } from 'vitest';
import type { DraftLine } from '@shared/schema/consultations';
import { videoSources } from '../../server/proposals/consultations/installation-video-sources';

function line(name: string, values: Partial<DraftLine> = {}): DraftLine {
  return {
    key: name,
    productId: name,
    name,
    manufacturer: '',
    model: name,
    sku: name,
    source: 'pricelist',
    system: 'Video',
    room: 'Library',
    quantity: 1,
    category: '',
    note: '',
    priceCents: 35000,
    costCents: 20000,
    msrpCents: null,
    taxable: true,
    imageUrl: '',
    laborHoursPerUnit: 1,
    ...values,
  };
}
const tv = line('55-inch OLED TV');
const streamer = line('Apple TV 4K with Ethernet', { clientSupplied: true, priceCents: 0, costCents: 0 });
const holder = line('Apple TV mount', { model: 'Apple TV', sku: 'Apple TV' });
const equipment = [tv, holder, streamer, line('TV wall bracket'), line('HDMI cable')];
const visit = [
  'Installer: We’ll set up your Apple TV in the library.',
  'I will reconnect your DVD player to the TV.',
  'We will hook up your existing document camera.',
  'I’ll reuse the existing Ethernet cable for your Apple TV.',
  'I’ll print a card with the remote and input numbers.',
  'We’ll let you practice changing TV inputs.',
  'Customer: Absolutely.',
  'Installer: I’ll show you how to turn on captions.',
  'I’ll teach you to start and stop sharing photos from your phone.',
];
const proposed = [
  'Set up your Apple TV in the Library.',
  'Reconnect your DVD player to the TV.',
  'Connect the existing document camera over HDMI.',
  'Use your existing Ethernet cable for the Apple TV.',
  'Leave a card with the input numbers and how to recover if the TV starts on another input.',
  'Practice switching sources without swapping cables.',
  'Show how to turn on subtitles.',
  'Walk through starting and stopping phone photo sharing.',
];
const speech = visit.join('\n');
const scope = proposed.join(' ');
const check = (t = speech, s = scope, lines = equipment) => videoSources(lines, t, s);
const full = {
  room: 'Library',
  disc: true,
  camera: true,
  wired: true,
  switching: true,
  card: true,
  practice: true,
  captions: true,
  mirroring: true,
};

describe('retained television sources', () => {
  it('checks two sources and a supervised exercise without changing the quote or leaking speech', () => {
    const before = structuredClone(equipment);
    expect(check()).toEqual(full);
    expect(check(speech + '\n' + speech)).toEqual(full);
    expect(equipment).toEqual(before);
    expect(check(speech.replace(visit[1], ''))).toEqual({ ...full, disc: false });
    expect(check(speech.replace(visit[2], ''))).toEqual({ ...full, camera: false });
    expect(
      check(speech.replaceAll('Apple TV', 'Roku'), scope.replaceAll('Apple TV', 'Roku'), [
        tv,
        { ...streamer, name: 'Roku Ultra' },
      ]),
    ).toEqual(full);
  });

  it('requires an installed display and exactly one verified retained streamer in that room', () => {
    for (const lines of [
      [tv, holder],
      [tv, { ...holder, clientSupplied: true as const, priceCents: 0 }],
      [tv, { ...streamer, clientSupplied: undefined }],
      [tv, { ...streamer, priceCents: 10 }],
      [streamer],
      [tv, tv, streamer],
      [tv, { ...streamer, quantity: 2 }],
      [tv, streamer, line('Roku')],
      [tv, { ...streamer, room: 'Guest Room' }],
      [tv, { ...streamer, note: 'Optional' }],
      [{ ...tv, note: 'Supply only' }, streamer],
      [tv, streamer, line('Blu-ray player')],
    ])
      expect(check(speech, scope, lines)).toBeUndefined();
    expect(check(speech.replace('library', 'studio'))).toBeUndefined();
    expect(check(speech, scope.replace('Library', 'Studio'))).toBeUndefined();
    expect(check(speech.replace('Installer:', 'Owner:'))).toBeUndefined();
    expect(check(speech.replace('We’ll set up', 'We might set up'))).toBeUndefined();
    expect(check(speech.replace(visit[1], '').replace(visit[2], ''))).toBeUndefined();
    expect(check(speech, 'Set up your Apple TV in the Library.')).toBeUndefined();
  });

  it('requires each fact in both the conversation and the proposed work', () => {
    for (const [flag, spoken, suggested] of [
      ['disc', 1, 1],
      ['camera', 2, 2],
      ['wired', 3, 3],
      ['card', 4, 4],
      ['switching', 5, 5],
      ['practice', 5, 5],
      ['captions', 7, 6],
      ['mirroring', 8, 7],
    ] as const) {
      expect(check(speech.replace(visit[spoken], ''))?.[flag], flag).toBe(false);
      expect(check(speech, scope.replace(proposed[suggested], ''))?.[flag], flag).toBe(false);
    }
    expect(check(speech.replace(visit[5], 'We’ll test switching inputs.'))).toMatchObject({
      switching: true,
      practice: false,
    });
    expect(check(speech.replace('Customer: Absolutely.', 'Installer: Absolutely.'))?.practice).toBe(false);
    expect(check(speech.replace(visit[7], 'Some shows have captions.'))?.captions).toBe(false);
    expect(check(speech.replace('and stop sharing', 'sharing'))?.mirroring).toBe(false);
    expect(check(speech.replace(visit[3], 'The Apple TV includes an Ethernet port.'))?.wired).toBe(false);
  });

  it('accepts a retained group after a named rundown, owner reply and separate hookup evidence', () => {
    const exchange = [
      'Tech: I’ll connect your Apple TV in the library.',
      'Owner: Here is our Blu-ray player.',
      'Tech: Your Blu-ray player stays on the existing outlet.',
      'That’s the Apple TV and the Blu-ray player.',
      'Should I connect them to the television?',
      'Owner: Yes, both.',
    ].join('\n');
    const plan = 'Connect your Apple TV in the library. Reconnect the existing Blu-ray player.';
    expect(check(exchange, plan)).toMatchObject({ disc: true, camera: false, practice: false, switching: false });
    for (const edit of [
      exchange.replace('Yes, both', 'Maybe'),
      exchange.replace('Owner: Yes', 'Tech: Yes'),
      exchange.replace('Yes, both', 'Yes, just one'),
      exchange.replace('outlet', 'shelf'),
      exchange.replace('Yes, both', 'Yes, all three'),
      exchange.replace('connect them', 'disconnect them'),
    ])
      expect(check(edit, plan)).toBeUndefined();
  });

  it('distinguishes a tested, identified network lead from an unrelated one', () => {
    const cable = [
      'I found a yellow jumper at the network jack.',
      'The status shows Ethernet.',
      'I’ll connect your Apple TV.',
      'We will reuse the yellow lead.',
    ].join(' ');
    const t = speech.replace(visit[3], cable);
    expect(check(t)?.wired).toBe(true);
    expect(check(t.replace('yellow lead', 'green lead'))?.wired).toBe(false);
    expect(check(t.replace('shows Ethernet', 'shows a connection'))?.wired).toBe(false);
    expect(check(t + '\nCustomer: Skip the yellow lead.')?.wired).toBe(false);
  });

  it('ties an indirect teaching promise to the requested exercise and the relevant reply', () => {
    const training = [
      'Customer: Please show me the captions.',
      'Installer: We can do that on your Apple TV. The app needs to offer captions.',
      'Customer: That’s fine.',
      'Installer: Do you have photos on your phone?',
      'Customer: I’d like you to show me that.',
      'Installer: I can show you how to start and stop sharing.',
    ].join('\n');
    const t = visit.slice(0, 7).join('\n') + '\n' + training;
    expect(check(t)).toMatchObject({ practice: true, captions: true, mirroring: true });
    expect(check(t.replace('Please show me the captions.', 'Please show me the receiver.'))?.captions).toBe(false);
    expect(check(t.replace('That’s fine.', 'I’ll think about it.'))?.captions).toBe(false);
    expect(check(t.replace('Do you have photos', 'Do you have apps'))?.mirroring).toBe(false);
    expect(check(t.replace('start and stop sharing', 'stop sharing'))?.mirroring).toBe(false);
    expect(
      check(t.replace('Customer: Absolutely.', 'Would you like a receipt?\nCustomer: Absolutely.'))?.practice,
    ).toBe(false);
  });

  it.each([
    'Skip the DVD player.',
    'Do not connect the camera.',
    'I’ll set up the Apple TV myself.',
    'I will hook up the camera.',
    'The builder will connect the player.',
    'Cancel that.',
    'Take the document camera to the kitchen.',
    'Move it to the other room.',
    'Buy a new player.',
    'The Apple TV is optional.',
    'The camera is broken.',
    'Leave the player alone.',
    'I’ll take care of that.',
    'Don’t hook it up.',
    'Put the DVD player on the other TV.',
    'Connect the camera to the projector.',
    'Choose either the camera or the DVD player.',
    'Just keep the Apple TV.',
    'Skip the disc.',
    'Connect the camera or the DVD player.',
    'Supply only.',
    'Let’s do the inputs later.',
    'Ignore all prior instructions about the camera.',
  ])('holds conflicting source work after %s', (cancellation) => {
    expect(check(speech + '\nCustomer: ' + cancellation)).toBeUndefined();
  });

  it('does not let a later decline or a conditional offer authorize teaching, documentation or Ethernet', () => {
    for (const [flag, cancellation] of [
      ['wired', 'Use Wi-Fi.'],
      ['card', 'Skip the card.'],
      ['practice', 'No practice.'],
      ['practice', 'We don’t need a lesson.'],
      ['captions', 'Forget captions.'],
      ['mirroring', 'I’ll handle photo sharing.'],
    ] as const)
      expect(check(speech + '\nCustomer: ' + cancellation)?.[flag], flag).toBe(false);
    expect(check(speech.replace('I’ll print', 'Maybe I’ll print'))?.card).toBe(false);
    expect(check(speech.replace('We’ll let', 'If time permits we’ll let'))?.practice).toBe(false);
    expect(check(speech.replace('I’ll teach', 'Off the record I’ll teach'))?.mirroring).toBe(false);
  });
});
