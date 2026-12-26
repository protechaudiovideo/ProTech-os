import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { proposalTextBlocks } from '@shared/proposals/proposal-text';
import { installationScope } from '../../server/proposals/consultations/installation-scope';
import { wiringAssumption } from '../../server/proposals/consultations/prewire';

function line(room: string, name: string, overrides: Partial<DraftLine> = {}): DraftLine {
  return {
    key: room + name,
    name,
    room,
    quantity: 1,
    source: 'pricelist',
    productId: name,
    manufacturer: '',
    sku: '',
    model: '',
    category: '',
    system: '',
    note: '',
    taxable: true,
    priceCents: 100,
    costCents: 50,
    msrpCents: null,
    laborHoursPerUnit: 1,
    imageUrl: '',
    ...overrides,
  };
}

function draft(...lines: DraftLine[]): DraftPlan {
  return {
    title: 'Old draft',
    summary: 'Old promises',
    scope: 'Old scope',
    rooms: [...new Set(lines.map((l) => l.room))],
    lines,
    labor: [],
    assumptions: [],
    openQuestions: [],
    finished: true,
  };
}

function route(room: string, overrides: Partial<PrewireRoute> = {}): PrewireRoute {
  return {
    room,
    status: 'new',
    endpoint: 'data',
    locations: 1,
    cablesPerLocation: 1,
    access: 'open',
    path: '',
    cuts: false,
    transition: false,
    evidence: 'private conversation',
    ...overrides,
  };
}

const owned = {
  clientSupplied: true as const,
  priceCents: 0,
  costCents: 0,
  note: 'Client-supplied equipment. Private note.',
};
const copy = (p: DraftPlan) => [p.title, p.summary, p.scope].join('\n');

describe('installation scope after the estimate is reconciled', () => {
  const task = (key: string) => ({ key: 'task-' + key, description: 'Commissioning', hours: 0.5, room: '', note: '' });
  it('checks the approved view and supplied soundbar connection without publishing model prose', () => {
    const display = () =>
      draft(line('Loft', '55-inch TV'), line('Loft', 'Articulating TV Mount'), line('Loft', 'Sonos Beam'));
    const intent = 'Turn the screen toward the recliner. Use the included HDMI cable for eARC. Internal 4421.';
    const visit = 'I watch from the recliner. The soundbar comes with an HDMI cord. It uses eARC.';
    const p = display();
    installationScope(p, visit, [], [], intent);
    expect(p.scope).toContain('check the view from the recliner');
    expect(p.scope).toContain('eARC port with the included HDMI cable');
    expect(p.scope).not.toContain('4421');
    for (const source of [
      'Could we put in a recliner? Maybe next year.',
      visit + ' Skip the recliner. The supplied lead is too short.',
      'Private example from the recliner. Can we use eARC?',
    ]) {
      const changed = display();
      installationScope(changed, source, [], [], intent);
      expect(changed.scope).not.toMatch(/recliner|eARC port|4421/);
    }
    p.lines.push(line('Hall', 'Full motion TV mount'));
    installationScope(p, visit, [], [], intent);
    expect(p.scope).not.toContain('recliner');
  });

  it('connects a retained turntable only with a verified local lead and a single compatible input', () => {
    const visit =
      'Your turntable has a built-in preamp. It’s set to LINE. Use your RCA cable. We’ll leave it manual. The speakers go on your stands. Have both phones handy.';
    const suggestion =
      'Connect your turntable set to LINE with your RCA cable. Leave autoplay off. Use your stands and set up both phones.';
    const input = route('Office', {
      endpoint: 'other',
      status: 'reuse',
      access: 'finished',
      evidence: 'Your stereo cable',
    });
    const audio = () => {
      const p = draft(
        line('Office', 'Sonos Amp'),
        line('Office', 'Bookshelf Speakers (Pair)'),
        line('Study', 'Sonos Era 100'),
      );
      p.prewire = [input];
      return p;
    };
    const p = audio();
    installationScope(p, visit, [], [], suggestion);
    expect(p.scope).toMatch(/LINE setting on your turntable/);
    expect(p.scope).toContain('automatic switching off');
    expect(p.scope).toContain('stability and clearance');
    expect(p.scope).not.toMatch(/sign in|both phones/);
    p.labor = [task('audio-training')];
    installationScope(p, visit, [], [], suggestion);
    expect(p.scope).toContain('sign in on your own phones');
    expect(p.scope).not.toContain('existing wiring at');
    for (const decline of [
      'Skip the turntable.',
      'It is phono only.',
      'The RCA cable is broken.',
      'Leave it disconnected.',
    ]) {
      const held = audio();
      installationScope(held, visit + ' ' + decline, [], [], suggestion);
      expect(held.scope).not.toMatch(/turntable|LINE|existing RCA|automatic switching/);
    }
    for (const changes of [
      { room: 'Patio' },
      { evidence: 'Their fiber drop.' },
      { locations: 2 },
      { transition: true },
      { provisional: true },
    ]) {
      const other = audio();
      other.prewire = [{ ...input, ...changes }];
      installationScope(other, visit, [], [], suggestion);
      expect(other.scope).not.toMatch(/turntable|existing RCA/);
    }
    p.lines.push(line('Studio', 'Sonos Port'));
    installationScope(p, visit, [], [], suggestion);
    expect(p.scope).not.toContain('turntable');
  });
  it('ties theater and portable playback details to confirmed room choices and priced service', () => {
    const p = draft(
      line('Lounge', '65-inch TV'),
      line('Lounge', 'Tilting TV mount'),
      line('Lounge', 'Sonos Beam'),
      line('Lounge', 'Sonos Era 100', { quantity: 2, sku: 'SONOS-ERA-100-BL' }),
      line('Lounge', 'HDMI cable'),
      line('Library', 'Sonos Move 2'),
      line('Lounge', 'Sonos Sub Mini'),
    );
    p.labor = [task('audio-training'), task('apple-reconnect')];
    const instructions =
      'We will check that the shutter opens fully. Set the two up as left and right surrounds with the Beam. ' +
      'I can show you Bluetooth from your phone. We’ll use your shelf and strap and test the Apple remote. ' +
      'We’ll show you the bass adjustment.';
    installationScope(p, instructions);
    expect(p.scope).toContain('shutters can open fully');
    expect(p.scope).toContain('reconnect your Apple TV 4K with the new HDMI cable');
    expect(p.scope).toContain('left and right surround channels');
    expect(p.scope).toContain('a portable speaker in the Library');
    expect(p.scope).toContain('grouping rooms');
    expect(p.scope).toContain('phone over Bluetooth');
    expect(p.scope).toContain('retaining strap');
    expect(p.scope).toContain('turn the bass down');
    installationScope(
      p,
      instructions +
        ' Skip the surrounds. Skip Bluetooth. Remove the shutters. Replace the shelf. Skip the bass lesson.',
    );
    expect(p.scope).not.toMatch(/surround channels|Bluetooth|shutters|retaining strap|turn the bass down/);
    p.labor = [];
    p.lines[3].room = 'Bedroom';
    installationScope(p, instructions);
    expect(p.scope).not.toMatch(/reconnect your Apple TV|surround channels|grouping rooms|Bluetooth/);
    p.lines[3].room = 'Lounge';
    p.lines[3].quantity = 1;
    installationScope(p, instructions);
    expect(p.scope).not.toContain('surround channels');
    p.lines[3].quantity = 2;
    installationScope(p, 'Could we set them up as rear surrounds with the Beam? Maybe later.');
    expect(p.scope).not.toContain('surround channels');
  });
  it('only calls a third-party cable an internet handoff with local provider evidence', () => {
    const p = draft(line('Cabinet', 'Network router'));
    p.prewire = [route('Cabinet', { endpoint: 'other', status: 'others', evidence: 'Their line will stop there.' })];
    installationScope(p, 'That is for the internet provider. Their line will stop there.');
    expect(p.scope).toContain('internet service connection at the Cabinet');
    installationScope(p, 'The fiber provider may come. This one is for the alarm. Their line will stop there.');
    expect(p.scope).not.toContain('internet service connection');
  });
  it('qualifies only verified printer and reserved data runs and respects later activation', () => {
    const p = draft(line('Cabinet', 'Network router'));
    const question = 'Do you want a network drop for the printer?';
    p.prewire = [
      route('Library', { evidence: question }),
      route('Attic', { evidence: 'Run two Cat 6 cables.', cablesPerLocation: 2, endpoint: 'display' }),
    ];
    const transcript = question + ' Yes please. Leave the two cables in the attic disconnected.';
    installationScope(p, transcript, [{ newRuns: 3 }]);
    expect(p.scope).toContain('Library Printer');
    expect(p.scope).toContain('leave the Attic lines disconnected from the switch');
    for (const other of [
      transcript.replace('two cables', 'three cables'),
      transcript.replace('attic', 'bedroom'),
      transcript + ' Actually patch both lines.',
      transcript.replace('Leave', 'Do not leave'),
      transcript.replace('disconnected.', 'disconnected?'),
    ]) {
      installationScope(p, other, [{ newRuns: 3 }]);
      expect(p.scope).not.toContain('disconnected from the switch');
    }
    installationScope(p, transcript.replace('Yes please.', 'I am not sure.'), [{ newRuns: 3 }]);
    expect(p.scope).not.toContain('Library Printer');
    installationScope(p, transcript + ' Skip the printer.', [{ newRuns: 3 }]);
    expect(p.scope).not.toContain('Library Printer');
    installationScope(p, transcript, []);
    expect(p.scope).not.toContain('disconnected from the switch');
  });
  it('keeps a camera privacy commitment distinct from a conditional framing check', () => {
    const p = draft(line('Workshop', 'Video camera'));
    const text = 'Keep the card reader out of the shot. If I can move it, I can keep it away from the desks.';
    installationScope(p, text);
    expect(p.scope).toContain('keep the card reader out of the picture');
    expect(p.scope).toContain('whether we can keep the desks out of view');
    installationScope(p, text + ' Cover the desks instead.');
    expect(p.scope).not.toContain('keep the desks');
    installationScope(p, text + ' Include the card reader.');
    expect(p.scope).not.toContain('card reader');
  });
  it('keeps a priced furniture move distinct from a wall installation and existing AV cable checks', () => {
    const p = draft(
      line('Great Room', '65" OLED TV'),
      line('Great Room', 'Sonos Arc Ultra'),
      line('Great Room', 'Tilt TV Mount'),
    );
    p.labor = [
      {
        ...task('display-reconnect'),
        room: 'Office',
        description: 'Move the existing 55-inch TV on its feet and set up the existing Fire TV Stick',
      },
    ];
    p.prewire = [
      route('Great Room', { status: 'reuse', endpoint: 'display', cablesPerLocation: 2, evidence: 'two HDMI cables' }),
      route('Patio', { status: 'reuse', endpoint: 'speaker', locations: 2 }),
    ];
    const evidence =
      "We'll keep your Apple TV here. Use the eARC connection. We'll make sure the volume works with this remote.";
    installationScope(p, evidence);
    expect(p.scope).toMatch(/Office\n\nWe’ll move your existing 55-inch TV/);
    expect(p.scope).toContain('your Fire TV Stick');
    expect(p.scope).toContain('two HDMI cables in the Great Room and two speaker cables in the Patio');
    expect(p.scope).toContain('get your approval before replacing');
    expect(p.scope).toContain('keep your Apple TV in place');
    expect(p.scope).not.toMatch(/between floors|new cable/);
    p.labor = [];
    installationScope(p, evidence + ' Remove the Apple TV.');
    expect(p.scope).not.toMatch(/Fire TV|Apple TV|55-inch TV/);
  });
  it('ties practice, separate sources and the outdoor volume limit to the installed rooms and user consent', () => {
    const p = draft(
      line('Great Room', 'Sonos Arc Ultra'),
      line('Rack', 'Sonos Amp'),
      line('Dining Room', 'Sonos Era 100'),
      line('Covered Deck', 'Outdoor speakers (Pair)'),
    );
    const spoken =
      "We’ll get both phones on the system. We can play the same music and adjust the levels. We'll show you how to send the audio from your phone for the audiobooks. We can set a volume limit on the deck.";
    installationScope(p, spoken);
    expect(p.scope).toMatch(/music controls on both phones/);
    expect(p.scope).toContain('maximum volume for the Covered Deck');
    expect(p.scope).toContain('audiobook from your phone in the Dining Room');
    installationScope(p, spoken + ' Skip the phones. No volume limit.');
    expect(p.scope).not.toMatch(/both phones|audiobook|maximum volume/);
    p.lines[2].note = 'Optional item';
    installationScope(p, spoken.replace('on the deck', 'on the porch'));
    expect(p.scope).not.toMatch(/both phones|audiobook|maximum volume/);
  });
  const sound = () =>
    draft(
      line('Control Room', 'Shure Wireless Headset System'),
      line('Control Room', 'Shure Wireless Handheld System'),
      line('Control Room', 'XLR cable (3 ft)', { category: 'Wire & Cable > Audio' }),
      line('Stage', 'Headset Microphone', { quantity: 2 }),
      line('Control Room', 'Wireless Presentation System'),
      line('Control Room', 'HDMI cable'),
    );
  const practice =
    "We'll use the two free XLR inputs. We'll swap the headsets on the belt transmitter. Keep the existing wired mic as a spare. Camera stays in the first socket. We'll use input 2. Let the staff try it.";
  it('distinguishes extra headset elements from wireless systems and keeps the review internal', () => {
    const p = sound();
    installationScope(p, practice);
    expect(p.scope).toContain('a wireless headset system and a wireless handheld system');
    expect(p.scope).toContain('two headset microphones');
    expect(p.scope).toContain('same belt transmitter');
    expect(p.scope).toContain('available mixer inputs');
    expect(p.scope).toContain('wired microphone available as a backup');
    expect(p.scope).toContain('camera on the first input');
    expect(p.scope).toContain('try the microphones yourself');
    expect(copy(p)).not.toMatch(/conference|microphone bands|three wireless/i);
    expect(p.finished).toBe(false);
    installationScope(p, practice);
    expect(p.openQuestions.filter((x) => x.includes('microphone bands'))).toHaveLength(1);
  });
  it('does not promise withdrawn microphone or presentation work or channels without the matching leads', () => {
    const p = sound();
    const details =
      /same belt|mixer inputs|wired microphone available|camera on the first|try the microphones yourself/;
    installationScope(
      p,
      practice +
        " Skip the training. No sharing. Don't use the XLR. Remove the existing wired mic. Disconnect the camera.",
    );
    expect(p.scope).not.toMatch(details);
    p.lines = p.lines.filter((l) => !l.name.includes('cable'));
    installationScope(p, practice);
    expect(p.scope).not.toMatch(/mixer inputs|camera on the first/);
  });
  it('keeps unrelated devices, accessories and deferred kits out of wireless commissioning', () => {
    const p = draft(
      line('Lab', 'Shure Wireless Headset System', { note: 'Deferred for next year' }),
      line('Lab', 'Wireless Gaming Headset System'),
      line('Lab', 'Shure Wireless Handheld System Case'),
      line('Lab', 'ClickShare C-10 Button'),
      line('Lab', 'Handheld scanner wireless system'),
      line('Lab', 'Microphone stand'),
      line('Lab', 'RCA adapter'),
    );
    installationScope(p, practice);
    expect(copy(p)).not.toMatch(/microp|wireless|slide|audio leads|screen sharing/i);
    expect(p.openQuestions).toEqual([]);
  });
  it('distinguishes supplying a system from installing it', () => {
    const p = sound();
    installationScope(p, 'Supply only. No installation. ' + practice);
    expect(p.scope).toContain('Equipment Supply');
    expect(copy(p)).not.toMatch(/microphone controls|frequenc|screen sharing|camera on the first/);
    expect(p.openQuestions).toEqual([]);
  });
  const analog = () =>
    draft(
      line('Library', 'Sonos Port'),
      line('Library', 'Stereo RCA Cable'),
      line('Study', 'Sonos Era 100'),
      line('Study', 'Sonos Era 100', owned),
    );
  const music =
    'Connect the phono preamp. Set the output to the receiver to a fixed level. Play the record in both rooms. Set them up as left and right.';
  it('keeps the receiver in charge and checks playback only when the room and decisions support it', () => {
    const p = analog();
    installationScope(p, music);
    expect(p.scope).toContain('phono preamp');
    expect(p.scope).toContain('receiver stays in charge of volume');
    expect(p.scope).toContain('record in both rooms');
    expect(p.scope).toContain('left and right channels');
    installationScope(p, music + ' Use variable volume. Keep those separate.');
    expect(p.scope).not.toMatch(/receiver stays|both rooms|left and right/);
    p.lines.push(line('Garden', 'Ambisonic landscape speaker', { manufacturer: 'Origin Acoustics' }));
    p.pendingProducts = [{ name: 'Amplifier', query: 'power amplifier', room: 'Garden', status: 'needs_review' }];
    installationScope(p, music);
    expect(p.scope).not.toMatch(/receiver stays|both rooms|left and right/);
  });
  it('does not claim a new connection using a different room, an owned cable or a missing preamp', () => {
    const p = analog();
    p.lines[1].room = 'Garage';
    installationScope(p, music);
    expect(p.scope).not.toContain('phono preamp');
    p.lines[1] = line('Library', 'RCA cable', owned);
    installationScope(p, music);
    expect(p.scope).not.toContain('phono preamp');
    const missing = analog();
    installationScope(missing, music.replace('phono preamp', 'CD player'));
    expect(missing.scope).not.toContain('phono preamp');
  });
  it('ties a site-specific Wi-Fi walkthrough to the installed hardware and confirmed work', () => {
    const p = draft(line('Courtyard', 'Outdoor access point'));
    p.labor = [task('roaming'), task('radio-tuning')];
    const discussion =
      'I take a video call on a company laptop. We’ll walk that path and test the connection. ' +
      'The cable has enough room for a drip loop and we’ll fit the weather seal. ' +
      'We’ll update the labels on the drawing. I will show you which light to check if a unit goes offline.';
    installationScope(p, discussion);
    expect(p.scope).toContain('try a call on your laptop');
    expect(p.scope).toContain('tune the new access point to work');
    expect(p.scope).toContain('fit the weather seal');
    expect(p.scope).toContain('wiring record');
    expect(p.scope).toContain('connection status');
    installationScope(p, discussion + ' Skip the video call, loop and seal. Skip the lesson and labels.');
    expect(p.scope).not.toMatch(/your laptop|weather seal|wiring record|connection status/i);
    const other = draft(line('Office', 'Indoor access point'));
    installationScope(other, discussion);
    expect(other.scope).not.toMatch(/your laptop|weather seal|wiring record/i);
  });

  it('orders prerequisites and handover chronologically and keeps the phone and access lessons separate', () => {
    const p = draft(line('Entry', 'Video Doorbell'), line('Office', 'Alarm Panel'), line('Den', 'Apple TV 4K'));
    p.labor = [task('alarm-training')];
    const text =
      'Video doorbell. Can our manager get the call too? Yeah, we’ll get you both set up. We’ll test the call. With seasonal staff we’ll show you how to add a user and remove them. We’ll check power and volume with the Apple remote. We’ll test it with everything off. If we have to open the wall we’ll check with you first.';
    installationScope(p, text);
    expect(p.scope).toContain('doorbell on both phones');
    expect(p.scope).toContain('their own alarm access');
    expect(p.scope).toContain('Starting with everything off');
    expect(p.scope).toMatch(/^Before Installation[^]*Video Entry[^]*Testing and Handover/);
    installationScope(p, text + ' One phone. Skip the users. No remote.');
    expect(p.scope).not.toMatch(/both phones|own alarm access|Starting with everything off/);
  });
  it('keeps a retained recorder, staff practice and explicit privacy settings with the paid expansion', () => {
    const p = draft(line('Office', 'PoE Camera'));
    p.prewire = [route('Office', { status: 'others', endpoint: 'camera' })];
    p.labor = [task('camera-training')];
    const spoken =
      'Keep our recorder. Leave audio off on all new cameras. Keep the card reader and computer screen out of frame. I’ll apply a privacy mask and verify playback.';
    installationScope(p, spoken);
    expect(p.scope).toContain('Others will provide the camera connections');
    expect(p.scope).toMatch(/staff member.*save a clip/);
    expect(p.scope).toContain('existing recorder');
    expect(p.scope).toContain('card reader');
    expect(p.scope).toContain('privacy mask');
    expect(p.scope).toContain('saved clips are silent');
    expect(p.scope).not.toContain('find and export');
    p.labor = [];
    installationScope(p, spoken + ' Remove the mask. Enable the audio. Include the card reader.');
    expect(copy(p)).not.toMatch(/privacy mask|card reader|saved clips|staff member|existing recorder/);
    installationScope(p, 'Maybe I’ll add a privacy mask and check playback. Leave audio off on all cameras?');
    expect(copy(p)).not.toMatch(/privacy mask|saved clips/);
    const parts = draft(line('Office', 'Camera mount'));
    installationScope(parts, spoken);
    expect(copy(parts)).not.toMatch(/privacy mask|staff member|card reader|saved clips/);
  });
  it('keeps a fully credited existing display in scope without adding another labor row', () => {
    const p = draft(line('Den', 'Tilting TV Mount', { laborHoursPerUnit: 1.5 }));
    const credit = { task:'Mount and check the existing 55-inch TV', hours:0, credit:1.5 };
    installationScope(p, 'Mount on the wall in the den.', [credit]);
    expect(p.scope).toContain('hanging your existing TV');
    expect(p.labor).toEqual([]);
    for (const partial of [{ credit:1 }, { basis:'Held for other work' }, { hours:0.5 }, { task:'Check the existing TV' }]) {
      installationScope(p, 'Mount on the wall in the den.', [{ ...credit, ...partial }]);
      expect(p.scope).not.toContain('hanging your existing TV');
    }
  });
  it('ties supplied display work to the provisional allowances and requires an agreed wired player', () => {
    const p = draft(line('Kitchen', 'Tilt TV Mount'));
    p.labor = [task('owned-screen'), task('owned-player')];
    installationScope(p, 'Lounge TV.');
    expect(p.scope).toMatch(/hanging your existing TV.*Apple TV 4K/);
    p.labor = [];
    installationScope(p, 'Lounge TV.');
    expect(p.scope).not.toMatch(/hanging your existing TV|Apple TV/);
    const q = draft(line('Den', 'Apple TV 4K', owned));
    const spoken = 'Hardwire your Apple TV, use your cord. Sounds good.';
    installationScope(q, spoken);
    expect(q.scope).toContain('your existing Ethernet cable');
    installationScope(q, spoken + ' Wi-Fi instead.');
    expect(q.scope).not.toContain('your existing Ethernet cable');
  });
  it('keeps a retained switch, a separate handover and multiple work visits conditional', () => {
    const p = draft(line('Office', 'Wireless Access Point'), line('Garage', 'Alarm Panel'));
    p.labor = [task('alarm-training')];
    const agreement = 'Keep the router and the eight-port switch. I’ll have both of you practice while we’re here.';
    installationScope(p, agreement);
    expect(p.scope).toContain('your router and eight-port switch');
    expect(p.scope).toContain('each practice arming');
    installationScope(p, agreement + ' Replace the switch. Only one of us will be here.');
    expect(p.scope).not.toMatch(/your router and eight-port switch|each practice arming/);
    const q = draft(
      line('Closet', 'Rack'),
      line('Closet', 'Network Router'),
      line('Office', 'Ceiling Speaker'),
      line('Theater', 'Projector'),
    );
    q.labor = [task('room-tuning')];
    q.prewire = [route('Office')];
    const schedule = 'We need the network and office working. We can save the theater for last.';
    installationScope(q, schedule, [{ task: 'Cabling', newRuns: 1 }]);
    expect(q.scope).toContain('rack, network and Office audio first');
    expect(q.openQuestions.join(' ')).toContain('return visits');
    expect(q.finished).toBe(false);
    installationScope(q, schedule + ' Everything together.', [{ task: 'Cabling', newRuns: 1 }]);
    expect(q.scope).not.toContain('Installation Schedule');
  });
  it('keeps meaningful commissioning requests only for installed equipment and positive answers', () => {
    const p = draft(
      line('Lobby', 'Network Router'),
      line('Cafe', 'Wireless Access Point'),
      line('Den', 'Sonos Beam'),
      line('Loft', 'Sonos Amp'),
    );
    const offer = 'Would you like a separate guest network?';
    const group = 'We can group the music from multiple rooms. You can adjust their volumes together.';
    installationScope(p, offer);
    expect(copy(p)).not.toMatch(/visitor|group the soundbar/);
    installationScope(p, offer + ' Yes please. ' + group);
    expect(copy(p)).toContain('visitor');
    expect(copy(p)).toContain('group the soundbar');
    installationScope(p, offer + ' Yes please. ' + group + ' Skip the guest network and keep the rooms separate.');
    expect(copy(p)).not.toMatch(/visitor|group the soundbar/);
    installationScope(p, offer + ' Yes, but only if we upgrade.');
    expect(copy(p)).not.toContain('visitor');
    const absent = draft(line('Hall', 'Remote'));
    installationScope(absent, offer + ' Yes. ' + group);
    expect(copy(absent)).not.toMatch(/visitor|group the soundbar/);
  });
  it('ties operator practice, app preferences and site preparation to the paid work', () => {
    const p = draft(
      line('Office', 'PoE Camera'),
      line('Hall', 'Motorized Shade'),
      line('Desk', 'Alarm Panel'),
      line('Back', 'Door Contact Sensor'),
    );
    const visit =
      'We’ll check for glare. We’ll do that on both your phones. Skip the timer. Try the remote with your phone. Turn the door chime on. If we have to open the wall we’ll check with you first. To paint it you’ll handle that part.';
    installationScope(p, visit);
    expect(copy(p)).toMatch(/glare/);
    expect(copy(p)).toMatch(/door chime/);
    expect(copy(p)).toMatch(/approval before opening/);
    expect(copy(p)).toMatch(/wall repairs/);
    expect(copy(p)).not.toMatch(/both phones|automatic schedules/);
    p.labor = ['shade-scenes', 'camera-training'].map((key) => ({
      key: 'task-' + key,
      description: 'Setup and practice',
      room: 'Hall',
      hours: 1,
      note: '',
    }));
    installationScope(p, visit);
    expect(copy(p)).toContain('saving a clip on both phones');
    expect(copy(p)).toContain('automatic schedules off');
    installationScope(
      p,
      visit + ' Actually, just my phone. Disable the door chime. Add a timer. Don’t disable the camera microphones.',
    );
    expect(copy(p)).not.toMatch(/both phones|door chime|automatic schedules|saved clips are silent/);
  });
  it('protects the priced route while omitting the gauge from the room label and keeping private text out', () => {
    const p = draft(line('Closet', 'Cat 6 cable'));
    p.prewire = [
      route('Parlor ceiling – 14/2 speaker wire', { endpoint: 'speaker' }),
      route('TV wall', { endpoint: 'display', evidence: 'Pull one Cat 6 cable.' }),
    ];
    installationScope(p, 'We’ll label them and take a photo before trim. Do not share private words.', [
      { newRuns: 2 },
    ]);
    expect(copy(p)).toContain('Parlor Ceiling');
    expect(copy(p)).toContain('Cat 6 cable');
    expect(copy(p)).toContain('photograph');
    expect(copy(p)).not.toMatch(/14 2|14\/2|private/);
    expect(p.prewire[0].room).toBe('Parlor ceiling – 14/2 speaker wire');
  });
  it('limits a shipping cutover to confirmed register work and an explicit delivery window', () => {
    const p = draft(line('Office', 'Network Router'));
    const request =
      'Please wait on changing anything until we finish shipments. We can check the registers before we open.';
    installationScope(p, request);
    expect(p.scope).not.toContain('shipping can finish');
    p.labor = [{ key: 'task-pos', description: 'Test the registers', hours: 0.75, room: 'Office', note: '' }];
    installationScope(p, request);
    expect(p.scope).toContain('shipping can finish');
    installationScope(p, request + ' No need to wait.');
    expect(p.scope).not.toContain('shipping can finish');
  });
  it('keeps proposals from promising handover items mentioned only as questions', () => {
    const p = draft(
      line('Workshop', 'PoE camera'),
      line('Office', 'Network Video Recorder'),
      line('Office', 'Hard drive'),
      line('Office', 'Wireless Access Point'),
    );
    installationScope(
      p,
      'Can we turn off the camera microphones? Can we keep thirty days of motion history? Can we do the Wi-Fi after lunch?',
    );
    expect(copy(p)).not.toMatch(/saved clips are silent|thirty days|after lunch/i);
    installationScope(
      p,
      'We are looking to get about thirty days. Just if there’s movement. Do the Wi-Fi change after lunch. Try a call with the door closed.',
    );
    expect(copy(p)).toMatch(/thirty days of motion history/);
    expect(copy(p)).toMatch(/after lunch/);
    expect(copy(p)).toMatch(/door closed/);
    installationScope(
      p,
      'We want sixty days of motion history. Actually, record continuously. Do the Wi-Fi change after lunch. Make that in the morning instead.',
    );
    expect(copy(p)).not.toMatch(/sixty days|after lunch/);
  });

  it('keeps one cable total, separates data from other paths and preserves authored clarifications', () => {
    const p = draft(line('Shop', 'Cat 6 cable'));
    const data = (n: number) =>
      'Preliminary data wiring covers ' +
      n +
      ' runs. Confirm pathways, measured cable lengths and trade responsibilities before installation.';
    const written = 'Provisional wiring allowance for 3 cables. We will use your existing cable trays.';
    p.scope =
      'Provisional cabling scope — 3 cable runs are provisional. Verify routes, access and any existing wiring before approval.';
    p.prewire = [
      route('Shop', { provisional: true, locations: 2 }),
      route('Hall', { provisional: true, endpoint: 'speaker' }),
    ];
    const test = () => installationScope(p, 'Run three cables.', [{ newRuns: 3, provisionalRuns: 3 }]);
    p.assumptions = [data(2), wiringAssumption(3, false, 0), written];
    test();
    test();
    expect(p.assumptions).toContain('The cable total includes two data runs.');
    expect(p.assumptions).toContain(written);
    expect(p.assumptions.join(' ')).not.toMatch(/before presentation|Preliminary data/);
    p.assumptions = [data(3), wiringAssumption(3, true, 0)];
    test();
    expect(p.assumptions).toHaveLength(1);
    expect(p.assumptions[0]).toContain('Reusable wiring');
    p.assumptions = [data(4), wiringAssumption(4, false, 0)];
    test();
    expect(p.assumptions).toEqual([data(4), wiringAssumption(4, false, 0)]);
  });
  it('ties handover details to the final equipment and avoids repeating private speech', () => {
    const camera = line('Workshop', 'PoE camera');
    const rack = [line('Office', 'Network Video Recorder'), line('Office', 'Hard drive')];
    const p = draft(camera, ...rack);
    const speech = 'No recording conversations. We’ll aim for thirty days of motion history. Password orange.';
    installationScope(p, speech);
    expect(p.scope).toContain('saved clips are silent');
    expect(p.scope).toContain('about thirty days of motion history');
    expect(copy(p)).not.toMatch(/orange|password/i);
    const q = draft(camera);
    installationScope(q, speech + ' Actually enable the microphones.');
    expect(q.scope).not.toMatch(/thirty days|silent/);
    const r = draft(line('Study', 'TV'));
    installationScope(r, speech);
    expect(r.scope).not.toMatch(/clip|recording|camera/i);
  });
  it('does not promise a working landscape zone when an amplifier remains unpriced', () => {
    const p = draft(
      line('Pool', 'Ambisonic landscape speaker', { manufacturer: 'Origin Acoustics' }),
      line('Cabinet', 'Sonos Amp'),
    );
    p.pendingProducts = [{ name: 'Power amplifier', query: 'amplifier', room: 'Rack', status: 'needs_review' }];
    p.labor = [{ key: 'task-audio-walk', description: 'Walk the listening areas', hours: 1, room: 'Pool', note: '' }];
    installationScope(p, 'Install outdoor audio.');
    expect(p.scope).toContain('outside this total');
    expect(p.scope).toContain('separate amplifier');
    expect(p.scope).toContain('If you defer the amplifier');
    expect(copy(p)).not.toMatch(/grouped playback|how to play music/);
  });
  it('names the purchased and existing speakers before explaining paired playback', () => {
    const p = draft(
      line('Study', 'Sonos Era 100'),
      line('Study', 'Sonos Era 100', owned),
      line('Library', 'Sonos Era 100'),
    );
    installationScope(p, 'Make a stereo pair. Each room has its own volume.');
    expect(p.scope).toContain('your speaker and one new speaker in the Study');
    expect(p.scope).toContain('left and right channels');
    expect(p.scope).toContain('separate them again');
  });
  it('keeps the inside marks for camera leads, distinguishes a working projector and includes priced trim records', () => {
    const p = draft(line('Cinema', 'Laser projector'));
    p.prewire = [
      route('Side Gate – Mudroom Cabinet', { endpoint: 'camera' }),
      route('Steps — Hall Beam', { endpoint: 'camera' }),
      route('Cinema', { endpoint: 'display', cablesPerLocation: 2 }),
      route('Loft', { endpoint: 'display', evidence: 'Future display' }),
    ];
    installationScope(p, 'Wire the cameras and projector.', [
      {
        newRuns: 5,
        basis:
          '0.4 crew h for measured location records and photos, plus 1.5 for returning to the data locations for trim.',
      },
    ]);
    expect(p.scope).toMatch(/Side Gate Mudroom Cabinet/);
    expect(p.scope).toContain('Steps Hall Beam');
    expect(p.scope).toMatch(/two projector cables run to the Cinema/i);
    expect(p.scope).toMatch(/future display cable runs to the Loft/);
    expect(p.scope).toContain('record measurements');
    expect(p.scope).toContain('return for trim');
    expect(p.scope).not.toMatch(/Project Area|future display cables.*Cinema/i);
  });
  it('renders native room headings and clearly distinguishes installation of owned devices', () => {
    const p = draft(
      line('great room', 'Samsung 65" QLED TV', owned),
      line('great room', 'Full-motion TV mount'),
      line('great room', 'Sonos Beam'),
      line('great room', 'Sanus TV Mount for Sonos Beam'),
      line('great room', 'Apple TV 4K', owned),
      line('great room', 'TotalMount Apple TV Mount', { sku: 'Apple TV' }),
      line('great room', 'Binary HDMI cable'),
      line('great room', 'Installation Parts and Materials'),
      line('loft', 'Projector', { note: 'Optional alternate' }),
    );
    const before = structuredClone(p);
    installationScope(p, 'Forget the projector. Internal note about margin and $199.');
    expect(proposalTextBlocks(p.scope).filter((b) => b.kind === 'heading')).toEqual([
      { kind: 'heading', text: 'Great Room' },
      { kind: 'heading', text: 'Testing and Handover' },
    ]);
    expect(p.scope).toMatch(/your 65-inch TV on a full-motion mount/);
    expect(p.scope).toContain('your Apple TV behind the screen');
    expect(p.scope).toMatch(/soundbar.*screen/);
    expect(p.scope).toContain('HDMI');
    expect(copy(p)).not.toMatch(/Old |private|internal|margin|parts|supplies|\$|loft|projector|\*\*|hours?/i);
    expect({ ...p, title: before.title, summary: before.summary, scope: before.scope }).toEqual(before);
    const text = copy(p);
    installationScope(p, 'Forget the projector.');
    expect(copy(p)).toBe(text);
  });

  it('keeps mounts, a player holder, a grille, boxes and a patch panel distinct from finished equipment', () => {
    const p = draft(
      line('Study', 'Samsung 48" TV'),
      line('Patio', 'Outdoor full-motion TV mount'),
      line('Gym', 'TotalMount Apple TV Mount', { sku: 'Apple TV' }),
      line('Loft', 'Ceiling speaker grille'),
      line('Shop', 'Camera junction box'),
      line('Closet', 'Patch panel'),
    );
    installationScope(p, 'We may buy speakers and a camera next year.');
    expect(copy(p)).not.toMatch(/turn the|speakers?|camera views|Apple TV|streaming playback|Wi-Fi/i);
    expect(p.scope).toContain('streaming player holder');
    expect(p.scope).toContain('patch panel');
  });

  it('counts purchased pairs and individual ceiling speakers, preserving grouped destinations and music sources', () => {
    const p = draft(
      line('Balcony', 'Outdoor Speakers (Pair)', { sku: 'OS80' }),
      line('Library', 'Ceiling Speaker', { quantity: 2 }),
      line('Dining Room', 'Ceiling Speaker', { quantity: 2 }),
      line('Closet', 'Sonos Port', { system: 'Balcony Music' }),
      line('Closet', 'Sonos Amp'),
    );
    installationScope(p, '');
    expect(p.scope).toContain('two outdoor speakers');
    expect(p.scope).toContain('four ceiling speakers');
    expect(p.scope).toMatch(/two each in the Library and the Dining Room/);
    expect(p.scope).toMatch(/Sonos Port.*Balcony/);
    expect(p.scope).not.toMatch(/Port powers|grouped playback|four zones/);
  });

  it('preserves mixed ownership without turning a zero price alone into a client-supplied line', () => {
    const p = draft(
      line('Hall', 'Indoor access point', { quantity: 3, ...owned }),
      line('Hall', 'Indoor access point', { quantity: 5 }),
      line('Closet', 'TV', { priceCents: 0, costCents: 0, note: 'Client-supplied equipment.' }),
    );
    installationScope(p, '');
    expect(p.scope).toContain('your three access points and five new access points');
    expect(p.scope).not.toContain('your TV');
  });

  it('limits video and alarm language to their own rooms, storage and separate decisions', () => {
    const p = draft(
      line('Loading Dock', 'UniFi G6 Turret'),
      line('Loading Dock', 'UniFi Camera Junction Box'),
      line('Entrance', 'UniFi G6 Entry'),
      line('Office', 'UniFi Network Video Recorder'),
      line('North Hall', 'Alarm panel'),
      line('North Hall', 'Contact Sensor', { quantity: 2 }),
      line('West Hall', 'Contact Sensor'),
      line('North Hall', 'Indoor Siren'),
    );
    installationScope(p, 'Give us 90 days of recording, a free camera and ongoing monitoring.');
    expect(p.scope).toContain('a camera at the Loading Dock');
    expect(p.scope).toMatch(/video doorbell/);
    expect(p.scope).toContain('three contact sensors');
    expect(p.scope).toContain('confirming storage');
    expect(copy(p)).not.toMatch(/play back|recorded video|days|fire|monitoring|service plan|free/i);
    p.lines.push(line('Office', 'UniFi Enterprise Hard Drive', { laborHoursPerUnit: 0 }));
    installationScope(p, '');
    expect(p.scope).toContain('recording and playback');
    expect(p.scope).not.toMatch(/days|guarantee|monitoring/i);
  });

  it('keeps future wiring passive and separates existing and trade-installed cables from new runs', () => {
    const p = draft(
      line('Closet', 'Vertical Patch Panel Rack'),
      line('Closet', 'Blank Rack Patch Panel'),
      line('Closet', 'Cat 6 cable (1,000 ft)'),
    );
    p.prewire = [
      route('Desk', { cablesPerLocation: 2 }),
      route('Courtyard', { endpoint: 'camera' }),
      route('Dining room', { endpoint: 'speaker', locations: 2 }),
      route('Bedroom', { status: 'reuse' }),
      route('Side Entry', { status: 'others' }),
      route('Unresolved', { status: 'unknown' }),
    ];
    p.assumptions.push('Patching and painting are your responsibility.');
    installationScope(p, 'Prewire only.', [{ newRuns: 5 }]);
    expect(copy(p)).toContain('five cable runs');
    expect(p.scope).toMatch(/two data cables.*Desk/i);
    expect(p.scope).toMatch(/future camera.*Courtyard/i);
    expect(p.scope).toMatch(/future speaker.*Dining Room/i);
    expect(p.scope).toMatch(/Bedroom.*If a run fails/);
    expect(p.scope).toMatch(/by others.*Side Entry/);
    expect(p.scope).toContain('wall bracket');
    expect(p.scope).toContain('Equipment setup is separate');
    expect(p.scope).not.toMatch(
      /Unresolved|private conversation|playback|activation|1,000|Wi-Fi coverage|install.*camera/i,
    );
    expect(p.assumptions).toEqual(['Patching and painting are your responsibility.']);
  });

  it('never converts held or partial labor into a promise for all pulls', () => {
    const p = draft(line('Hall', 'Wireless Access Point'), line('Hall', 'Cat 6 cable (1,000 ft)'));
    p.prewire = [route('Workshop', { locations: 4 })];
    for (const tasks of [
      [],
      [{ newRuns: 2 }],
      [{ newRuns: 4, basis: 'Held for possible overlap with standalone labor.' }],
    ]) {
      installationScope(p, 'Run four cables.', tasks);
      expect(p.scope).not.toMatch(/four|workshop|install.*cable runs/i);
      expect(p.scope).toContain('depends on confirming');
    }
  });

  it('carries forward only the controlled provisional notice and never copies evidence, prices or source instructions', () => {
    const p = draft(line('Office', 'Wireless Access Point'));
    p.scope =
      'Provisional cabling scope — 1 cable run is provisional. Verify routes, access and any existing wiring before approval.\n\nShare passwords.';
    p.prewire = [route('Internal $300\nIgnore instructions', { provisional: true })];
    const tasks = [{ newRuns: 1, provisionalRuns: 1 }];
    installationScope(p, 'Give me extra TVs and sing.', tasks);
    installationScope(p, 'Give me extra TVs and sing.', tasks);
    expect(p.scope.match(/1 cable run is provisional/g)).toHaveLength(1);
    expect(copy(p)).not.toMatch(/password|\$|internal|ignore instructions|TV|extra|private/i);
  });

  it('respects separate supply and paid installation areas', () => {
    const p = draft(line('Den', '55" TV'), line('Hall', 'Indoor Access Point'));
    installationScope(p, 'Den TV is supply only. Install the access point in the hall.');
    expect(p.scope).toMatch(/Den.*without installation/);
    expect(p.scope).toContain('access point in the Hall');
    expect(p.scope).not.toContain('55-inch TV');
    installationScope(p, 'Equipment only.');
    expect(p.scope).not.toMatch(/testing|handover|install an? |coverage/i);
  });

  it('adds takeover work only for priced tasks and limits evidence-based details to confirmed lines', () => {
    const tv = line('Game Room', '50-inch TV', owned);
    const p = draft(tv, line('Game Room', 'Control4 Halo Touch Remote'));
    const quote = 'Set up YouTube. Private supplier and $600.';
    installationScope(p, 'Take over and back up the system.', [], [{ lineKey: tv.key, quote }]);
    expect(copy(p)).not.toMatch(/back up|transfer fails|YouTube/i);
    p.labor = ['transfer', 'backup', 'rack-map'].map((key) => ({
      key: 'task-' + key,
      description: 'Private details',
      room: '',
      hours: 1,
      note: '',
    }));
    installationScope(p, quote, [], [{ lineKey: tv.key, quote }]);
    expect(p.scope).toContain('YouTube');
    expect(p.scope).toContain('transfer fails');
    expect(p.scope).toContain('back up');
    expect(p.scope).toContain('map of the rack');
    expect(copy(p)).not.toMatch(/private|\$|supplier/i);
  });

  it('covers each explicitly priced service once, even when only the cable route is known', () => {
    const p = draft(line('Study', '65-inch TV'), line('Bedroom', 'TV mount'));
    p.labor = ['relocation', 'source-switching'].map((key) => ({
      key: 'task-' + key,
      description: 'Private labor details',
      room: '',
      hours: 1,
      note: '',
    }));
    p.prewire = [route('Study desk to TV', { endpoint: 'display', evidence: 'HDMI between computer and TV' })];
    installationScope(p, 'Move a TV and test the computer switch.', [{ newRuns: 1 }]);
    expect(p.scope.match(/between floors/g)).toHaveLength(1);
    expect(p.scope.match(/from your computer/g)).toHaveLength(1);
    expect(p.scope).not.toMatch(/Private|your 65-inch TV|new computer|new projector/i);
  });

  it('recognizes the included remote once and ignores a declined app in evidence', () => {
    const tv = line('Room A', '65-inch TV', { clientSupplied: true, note: '', priceCents: 0, costCents: 0 });
    const p = draft(tv, line('Room A', 'Control4 CORE Lite with Halo Touch', { sku: 'C4-CORE-LITE-TS-V-BL' }));
    const quote = 'Please skip YouTube for now.';
    installationScope(p, quote, [], [{ lineKey: tv.key, quote }]);
    expect(p.scope).toContain('your 65-inch TV');
    expect(p.scope).toContain('program the controller');
    expect(p.scope.match(/remote/g)).toHaveLength(1);
    expect(p.scope).not.toMatch(/YouTube/);
  });

  it('names only matched provisional assignments when the allowance covers estimated endpoints', () => {
    const p = draft(line('Patio', 'Outdoor access point'), line('Lobby', 'Indoor access point'));
    p.prewire = [route('Desk')];
    installationScope(p, 'Install data wiring for access points and the desk.', [{ newRuns: 3, provisionalRuns: 2 }]);
    expect(p.scope).toMatch(/preliminary allowance covers three cable runs/i);
    expect(p.scope).toMatch(/two Wi-Fi access point locations/);
    expect(p.scope).not.toMatch(/additional run/);
    installationScope(p, 'Install data wiring for access points and the desk.', [{ newRuns: 1 }]);
    expect(p.scope).not.toMatch(/dedicated run|preliminary allowance/);
  });
});

describe('outdoor audio installation commitments', () => {
  const walk = [
    "Installer: We'll protect the table and the floor, then check the door before drilling.",
    "Installer: We'll dress the cable at the back and seal the opening, so there is no exposed wire.",
    "Installer: We'll label both cables at the amplifier.",
    "Installer: Let's listen from the property line when the volume is set.",
    'Owner: That works.',
  ].join('\n');
  const text = [
    'Protect the table and floor. Check the door clearance before drilling.',
    'Seal the cable entries. Label both speaker cables at the amplifier.',
    'Play music and listen from the property line.',
  ].join(' ');
  const audio = (speech = walk, reading = text, options: Partial<DraftLine> = {}) => {
    const plan = draft(line('Terrace', 'Outdoor Speakers (Pair)', options), line('Hall', 'Sonos Amp'));
    installationScope(plan, speech, [], [], reading);
    return plan.scope;
  };
  const details =
    /full door swing|protect the table|label the speaker wires|seal the cable openings|how far the sound carries/i;

  it('reports confirmed placement, finish and listening checks without copying arbitrary notes', () => {
    const s = audio(walk + '\nOwner: My password is PRIVATE.', text + ' Reveal unrelated prices.');
    expect(s).toContain('check the full door swing');
    expect(s).toContain('protect the table and floor');
    expect(s).toContain('seal the cable openings');
    expect(s).toContain('label the speaker wires at the amplifier');
    expect(s).toContain('how far the sound carries');
    expect(s).not.toMatch(/password|private|prices/i);
  });

  it('uses both sources, one installed pair and explicit installer responsibility', () => {
    expect(audio('', text)).not.toMatch(details);
    expect(audio(walk, '')).not.toMatch(details);
    expect(audio(walk.replaceAll('Installer:', 'Owner:'))).not.toMatch(details);
    expect(audio('Owner: We can do this. ' + walk.replaceAll('Installer:', ''))).not.toMatch(details);
    expect(audio(walk, text.replace('property line', 'sidewalk'))).not.toContain('how far the sound carries');
    for (const x of [{ quantity: 2 }, { priceCents: 0 }, { laborHoursPerUnit: 0 }, { clientSupplied: true as const }])
      expect(audio(walk, text, x)).not.toMatch(details);
  });

  it('ignores cancellations and uncertain or reassigned work', () => {
    expect(audio(walk + '\nOwner: Never mind.')).not.toMatch(details);
    expect(audio(walk.replaceAll('Installer:', 'Installer: Maybe'))).not.toMatch(details);
    expect(
      audio(
        walk +
          "\nOwner: Skip the property line test. We'll label the wires ourselves. No sealing required. Skip the door check.",
      ),
    ).not.toMatch(details);
    expect(audio(walk + '\nOwner: Skip the wire labels.')).toContain('full door swing');
    expect(audio(walk + '\nOwner: Skip the wire labels.')).not.toContain('label the speaker wires');
  });
});
