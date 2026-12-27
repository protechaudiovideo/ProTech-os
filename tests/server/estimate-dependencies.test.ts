import { describe, it, expect } from 'vitest';
import type { DraftPlan } from '@shared/schema/consultations';
import { checkDependencies } from '../../server/proposals/consultations/estimate-dependencies';

function check(speech: string, ...lines: (string | [string, number])[]) {
  const plan: DraftPlan = {
    title: 'Office',
    summary: '',
    scope: '',
    assumptions: [],
    rooms: [],
    openQuestions: [],
    labor: [],
    finished: false,
    lines: lines.map((entry, i) => {
      const [name, quantity]: [string, number] = typeof entry === 'string' ? [entry, 1] : entry;
      return {
        key: String(i),
        source: 'pricelist',
        productId: 'id' + i,
        name,
        manufacturer: '',
        model: '',
        sku: '',
        category: '',
        quantity,
        room: 'Equipment rack',
        system: 'Alarm',
        note: '',
        priceCents: 1,
        costCents: 1,
        msrpCents: null,
        laborHoursPerUnit: 0,
        taxable: false,
        imageUrl: '',
      };
    }),
  };
  const saved = structuredClone(plan);
  const gaps = checkDependencies(plan, speech);
  expect(plan).toEqual(saved);
  return gaps;
}

describe('system dependencies', () => {
  it('finds the desired series, port count and rack size from speech without echoing private text', () => {
    const issues = check(
      'Contact 555-123-4567. Use an Araknis three hundred and ten router. Twenty four port PoE switch. A twelve U rolling rack with vented panels. Pre-wire everything.',
      ['Araknis indoor access point', 4],
      'Rack patch panel',
      'Cat 6 keystone',
    );
    expect(issues.map((i) => i.key)).toEqual([
      'network.router',
      'network.switch',
      'network.cabling',
      'rack.enclosure',
      'rack.power',
      'rack.vent',
      'rack.management',
    ]);
    expect(issues.flatMap((i) => i.searches)).toEqual(
      expect.arrayContaining(['Araknis 310 router', 'Araknis 310 24 port PoE switch', '12U floor rack']),
    );
    expect(JSON.stringify(issues)).not.toContain('555');
  });

  it('checks a complete system without duplicating power, venting or bundled gear', () => {
    expect(
      check(
        'Include cabling and a rack with vented panels.',
        ['Access point', 5],
        'Router',
        'Managed 12-port PoE+ Switch',
        'Cat6 cable',
        '12U Floor Rack',
        '1U Vented panel',
        'Cable bars',
        'WattBox surge protector',
      ),
    ).toEqual([]);
    expect(check('Keep the existing router and switch. The rack is client supplied.', ['Access point', 2])).toEqual([]);
    expect(check('Use the existing gateway.', 'Wireless access point', 'PoE injector')).toEqual([]);
  });

  it('recognizes inadequate power provision, not just a switch', () => {
    expect(
      check('Keep the existing router.', ['Access point', 3], '8 port network switch', 'PoE injector').map(
        (i) => i.key,
      ),
    ).toEqual(['network.power']);
  });

  it('flags a known shortfall without requesting a duplicate switch or inferring unknown capacity', () => {
    const aps: [string, number] = ['Wi-Fi Access Point', 6];
    const gaps = check('', aps, 'Network router', '4-port PoE Switch');
    expect(gaps).toMatchObject([{ key: 'network.capacity', critical: true, searches: [] }]);
    expect(check('', aps, 'Network router', 'PoE Switch')).toEqual([]);
  });

  it('respects a declined plural after a glass break explanation and a later firm reversal', () => {
    const panel = 'Resideo ProSeries alarm panel';
    const speech = 'There is a glass break sensor. No glass breaks, skip window contacts.';
    expect(check(speech, panel).some(g => g.key === 'security.glass')).toBe(false);
    expect(check(speech + ' Actually add one glass break sensor.', panel).some(g => g.key === 'security.glass')).toBe(true);
  });

  it('does not ask for another controller or communicator on a confirmed local-only expansion', () => {
    const words = "That is a PROA7. Two spare zones. Add two ProSeries contact sensors. Take monitoring back off. Leave your alarm in place.";
    const parts: [string,number] = ['ProSeries contact sensor', 2];
    expect(check(words,parts).filter(g=>g.key.startsWith('security.'))).toEqual([]);
    expect(check(words + ' Actually supply a new alarm panel. We want alarm monitoring.',parts)
      .map(g=>g.key)).toEqual(expect.arrayContaining(['security.panel','security.cellular']));
  });

  it('checks quantities, secondary controls and radio dependencies', () => {
    const speech = 'Four door contacts. No motion. Add a secondary panel. Two glass break sensors.';
    const panel = 'Resideo ProSeries alarm panel';
    const gaps = check(speech, panel, ['ProSeries contact sensor', 2]);
    expect(gaps.map((g) => g.key)).toEqual([
      'security.cellular',
      'security.wifi',
      'security.keypad',
      'security.contacts',
      'security.glass',
    ]);
    expect(
      check(speech, panel, ['ProSeries contact sensor', 4], 'Wireless panel', 'LTE module', 'Wi-Fi module', [
        'Glass break sensor',
        2,
      ]),
    ).toEqual([]);
    expect(check('No monitoring. Use an existing keypad. No door contacts.', panel)).toEqual([]);
  });

  it('avoids inferring loads from powered devices or unrelated accessories', () => {
    expect(check('Wall mount the TV.', 'Powered outdoor speaker', 'Apple TV', 'Camera mounting kit')).toEqual([]);
    expect(check('No amplifier. Client supplied TV mount.', 'In-wall speaker', 'OLED TV')).toEqual([]);
    expect(
      check('Include speaker wire. Wall mount the display.', 'Passive speaker', 'OLED TV', 'Speaker mount').map(
        (i) => i.key,
      ),
    ).toEqual(['audio.amplification', 'audio.cable', 'video.mount']);
  });
});

it('prioritizes a missing system and holds a count shortfall without requesting duplicate equipment', () => {
  const gaps = check('Install three access points. Add four security cameras.', 'AP mounting kit', ['IP Camera', 2]);
  expect(gaps.filter((g) => g.key.startsWith('scope.'))).toMatchObject([
    { key: 'scope.access points', critical: true, searches: ['wireless access point'] },
    { key: 'scope.cameras', critical: true, searches: [] },
  ]);
  expect(gaps.find((g) => g.key === 'scope.cameras')?.question).toContain('4 or more');
});

it('respects later exclusions and does not source devices from wiring, ownership or options', () => {
  expect(
    check(
      'Install three cameras. Skip cameras. Install two owner-supplied speakers. Add optional new access points. Add cable for two TVs.',
    ),
  ).toEqual([]);
  expect(check('Install three cameras. Actually install two cameras.', ['Wireless camera', 2])).toEqual([]);
});

it('reconciles recap counts even after a separate future cable allowance and without selling a doorbell as a camera', () => {
  const result = check(
    'I think three security cameras for the doors, and those six access points for Wi-Fi. Budget running cable for additional cameras for the future.',
    ['UniFi G6 Turret', 2],
    'Video Doorbell Camera',
    ['Wireless access point', 5],
  );
  expect(result.filter((g) => g.key.startsWith('scope.'))).toMatchObject([
    { key: 'scope.access points', searches: [] },
    { key: 'scope.cameras', searches: [] },
  ]);
  expect(result.find((g) => g.key === 'scope.cameras')?.question).toContain('one of those views');
  expect(
    check('I think three security cameras for the doors.').find((g) => g.key === 'scope.cameras')?.searches,
  ).toEqual([]);
});
it('adds separate room allowances, de-duplicates a recap and respects changed counts', () => {
  const text = 'Install two cameras in the garage. Install one camera on the porch. Install one camera on the porch.';
  expect(check(text, ['IP camera', 2]).find((g) => g.key === 'scope.cameras')?.question).toContain('3 or more');
  expect(check(text, ['IP camera', 3]).some((g) => g.key === 'scope.cameras')).toBe(false);
  expect(check(text + ' Actually install two cameras.', ['IP camera', 2]).some((g) => g.key === 'scope.cameras')).toBe(
    false,
  );
  expect(
    check('Install two cameras. Add three more cameras as an option.', ['IP camera', 1]).find(
      (g) => g.key === 'scope.cameras',
    )?.question,
  ).toContain('2 or more');
});
it('distinguishes outdoor coverage and supplemental alarm detectors from similar equipment', () => {
  const result = check(
    'Install one outdoor access point. Install three supplemental smoke detectors upstairs. Add two monitored smoke detectors downstairs.',
    'Indoor access point',
    ['QC-PROSIXCMBOV', 4],
  );
  expect(result.filter((g) => g.key.startsWith('scope.'))).toMatchObject([
    { key: 'scope.outdoor access points', searches: [] },
    { key: 'scope.supplemental detectors', searches: [] },
  ]);
  expect(check('The electrician will install six smoke detectors.')).toEqual([]);
});

it('separates doorbell cameras and installation accessories from surveillance cameras', () => {
  expect(check('Install one video doorbell camera.', 'Video Doorbell Camera')).toEqual([]);
  expect(
    check('Install two cameras.', 'UACC-Camera-JB-B', 'UVC-G6-Entry', 'UVC-G6-Bullet-B').find(
      (g) => g.key === 'scope.cameras',
    )?.question,
  ).toContain('lists 1');
  expect(
    check(
      'Install two cameras in the garage. Install one camera in the yard.\nInstaller clarification. Install two cameras.',
      ['UVC-G6-Bullet-B', 2],
    ).some((g) => g.key === 'scope.cameras'),
  ).toBe(false);
});

it('keeps counts through unrelated answers, but honors cancellations and corrected totals', () => {
  const text = 'I think three security cameras for the doors. ';
  const gap = (tail: string) => check(text + tail, ['IP camera', 2]).some((g) => g.key === 'scope.cameras');
  expect(gap('No, all cameras are license free. You need a camera app.')).toBe(true);
  expect(gap('No monthly fee for cameras.')).toBe(true);
  expect(gap('We have no plans for additional cameras.')).toBe(true);
  expect(gap('No cameras.')).toBe(false);
  expect(gap('Skip the security cameras.')).toBe(false);
  expect(gap('Actually install two cameras.')).toBe(false);
});

it('ignores speaker labels even when a timestamp or numeric label precedes a purchase', () => {
  for (const label of ['Speaker 1:', '[00:04:23.300] Speaker 02:', 'SPEAKER_00:', '02:20 Speaker-3:']) {
    const signed = 'Speaker 1: What goes here?\n' + label + ' Supply two new cameras on the patio.';
    const plain = 'What goes here?\nSupply two new cameras on the patio.';
    expect(check(signed)).toEqual(check(plain));
    const speakers = signed.replace('cameras', 'speakers');
    expect(check(speakers).some(g => g.key === 'scope.speakers')).toBe(true);
  }
});

it('keeps model numbers out of quantities and respects a single-device withdrawal', () => {
  const scope = (transcript:string,...products:string[]) => check(transcript,...products).filter(g=>g.key.startsWith('scope.'));
  expect(scope('Order a Studio Link 4 speaker in the den.', 'Studio speaker')).toEqual([]);
  expect(scope('Please leave the subwoofer off this quote.')).toEqual([]);
  expect(scope('Order a portable speaker.\nActually skip that speaker.')).toEqual([]);
  expect(scope('Order two speakers in the den.\nOrder a speaker for the pool.\nSkip that speaker.', 'Studio speaker'))
    .toContainEqual(expect.objectContaining({key:'scope.speakers'}));
  expect(scope('Order 3 speakers in the lounge.', 'Studio speaker'))
    .toContainEqual(expect.objectContaining({key:'scope.speakers'}));
});

it('preserves wiring checks while reserving cable searches for new work', () => {
  const cabling = (statement:string) => check(statement, 'Two port network switch', 'Wireless access point')
    .find(g => g.key === 'network.cabling');
  expect(cabling('All the network runs are in place.')).toMatchObject({searches:[]});
  expect(cabling('Can you check the data drops?')).toMatchObject({searches:[]});
  expect(cabling('We might pull more Ethernet cable.')).toMatchObject({searches:[]});
  expect(cabling('Run three new Cat6 cables to this room.')?.searches).toContain('Cat 6 cable');
  expect(cabling('Please prewire the whole addition.')?.searches).toContain('Cat6 bulk cable');
});

it('distinguishes keeping an existing fixture from ordering another one', () => {
  expect(check('Please add a camera at the side gate and leave the existing doorbell alone.', 'Outdoor IP Camera').map(g => g.key))
    .not.toContain('scope.doorbells');
  expect(check('Add a camera at the gate and leave the back doorbell alone.', 'IP camera').map(g => g.key))
    .not.toContain('scope.doorbells');
  expect(check('Leave the existing doorbell alone. Install a doorbell at the workshop.', 'Outdoor IP Camera').map(g => g.key))
    .toContain('scope.doorbells');
});
it('does not order a new enclosure just because the switch goes in an existing rack', () => {
  const parts = ['Network router','16 port PoE switch'];
  for (const source of ['The office rack has space for the switch.', 'There is space left in the rack.']) {
    const review = check(source+' Add a network switch.',...parts);
    expect(review.find(g => g.key === 'rack.enclosure')?.searches ?? []).toEqual([]);
  }
  expect(check('The rack has room for a switch. Add a new rack in the garage.',...parts)
    .find(g => g.key === 'rack.enclosure')?.searches.length).toBeGreaterThan(0);
});

it('checks whether the selected network gateway routes before asking for another router', () => {
  const gateway = {name:'Ten port PoE Gateway',sku:'DEVICE',category:'Networking > Routers & Gateways',quantity:1};
  function lookup(overrides = {}, extra = '') {
    return checkDependencies({ summary:'', scope:'', lines: [
      {...gateway,...overrides}, {name:'Wireless Access Point', sku:'AP', quantity:2},
    ] }, 'Provide two wireless access points. '+extra).find(g => g.key==='network.router');
  }
  expect(lookup()).toMatchObject({critical:true,searches:[]});
  expect(lookup({},'Order a separate router. ' )?.searches).toContain('router');
  expect(lookup({quantity:0})?.searches).toContain('router');
  expect(lookup({category:'Lighting',name:'Lighting Gateway'})?.searches).toContain('router');
  expect(lookup({name:'SuperLink Gateway',sku:'USL-Gateway'})?.searches).toContain('router');
  expect(lookup({name:'Mount for PoE Gateway'})?.searches).toContain('router');
});
it.each(['The rack has barely any room.', 'There is no space left in the rack.', 'Maybe there is room in the rack.',
  'We are out of space in the rack.', 'Check whether the rack has space.', 'If the rack has space.'])('does not assume capacity when uncertain (%s)', source => {
  const gap = check(source+' Add two network switches.', 'Network router','16 port PoE switch').find(g => g.key==='rack.enclosure');
  if (gap) expect(gap.searches.length).toBeGreaterThan(0);
});
