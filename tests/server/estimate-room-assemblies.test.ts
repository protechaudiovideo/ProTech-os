import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import {
  compileDesign,
  designSkus,
  laborOnlyRoom,
  prewireOnlyRoom,
  declinedRoomPart,
  passiveWiringPart,
  suppliedEquipmentOnly,
  type Requirement,
} from '../../server/proposals/consultations/design';

function product(sku: string, room = '', name = sku): DraftLine {
  return {
    sku,
    room,
    name,
    key: sku,
    productId: sku,
    source: 'pricelist',
    model: sku,
    manufacturer: 'Origin Acoustics',
    category: '',
    system: '',
    quantity: 1,
    costCents: 50,
    priceCents: 100,
    msrpCents: null,
    taxable: true,
    note: '',
    imageUrl: '',
    laborHoursPerUnit: 0.5,
  };
}
function request(
  role: Requirement['role'],
  room: string,
  cites: number[],
  quantity = 1,
  state: Requirement['state'] = 'include',
  model = '',
): Requirement {
  return { role, room, cites, quantity, state, model };
}
function compile(transcript: string, requests: Requirement[], overrides: Partial<DraftPlan> = {}, skip?: RegExp) {
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    lines: [],
    rooms: [],
    labor: [],
    openQuestions: [],
    assumptions: [],
    finished: false,
    ...overrides,
  };
  const stock = designSkus.filter((s) => !skip?.test(s)).map((s) => product(s));
  const proof: { lineKey: string; quote: string }[] = [];
  compileDesign(plan, requests, stock, transcript, proof, []);
  return {
    plan,
    proof,
    parts: plan.lines.map((l) => l.sku),
    lines: (sku: string) => plan.lines.filter((l) => l.sku === sku).map((l) => [l.room, l.quantity]),
  };
}

describe('location and evidence boundaries', () => {
  it('keeps wall plates for jacks separate from a rack power display', () => {
    const p = compile('Add the white plate and two data jacks in the study. Add a six outlet WattBox in the cabinet.', [
      request('faceplate', 'Study', [1]),
      request('power', 'Cabinet', [2]),
    ]);
    expect(p.parts).not.toContain('WB-800-FP');
    expect(p.plan.openQuestions.join(' ')).toContain('data plates, jack counts');
  });
  it('requires the model, installation order and named room together for a replacement radio', () => {
    const r = request('ap', 'Library', [1, 2, 3]);
    const title = 'Araknis 520 indoor.';
    const put = 'Please put the new one up.';
    const room = 'Keep the upstairs unit, one replacement in the library.';
    const run = (a = title, b = put, c = room) => compile([a, b, c].join(' '), [r]).lines('AN-520-AP-I');
    expect(run()).toEqual([['Library', 1]]);
    expect(run('Araknis five twenty, indoor.')).toEqual([['Library', 1]]);
    expect(run('Old model.')).toEqual([]);
    expect(run(title, 'Put the new one up?')).toEqual([]);
    expect(run(title, put, 'One replacement in the office.')).toEqual([]);
    expect(run(title, put, 'Maybe a replacement in the library.')).toEqual([]);
    expect(run(title, put, 'No replacement in the library.')).toEqual([]);
    expect(run(title, put, 'One replacement in the library. Skip the Library access point.')).toEqual([]);
  });
  it('separates a camera vendor’s private switch from an ordered house switch without weakening whole-site holds', () => {
    const other = 'The builder handles cameras separately. They supply their own recorder and switch.';
    const line = 'Install the Araknis twenty-four port PoE switch in the utility room for our network.';
    const stock = 'AN-220-SW-R-24-POE';
    const held = request('switch', 'Whole house', [1, 2], 1, 'others');
    const wanted = request('switch', 'Utility room', [3]);
    const run = (a = other, b = line, state: Requirement['state'] = 'others') =>
      compile(a + ' ' + b, [{ ...held, state }, wanted]).lines(stock);
    expect(run()).toEqual([['Utility room', 1]]);
    expect(run(other, line, 'exclude')).toEqual([]);
    expect(run(other, line, 'existing')).toEqual([]);
    expect(run('They handle all switches and cameras. They supply their own recorder and switch.')).toEqual([]);
    expect(run(other, line.replace('our network', 'the cameras'))).toEqual([]);
    expect(run(other, line.replace('Install', 'Should we install').replace('.', '?'))).toEqual([]);
    expect(
      compile(other + ' Install a home network.', [held, request('network', 'Utility room', [3])]).parts.join(' '),
    ).not.toMatch(/SW-/);
  });
  it('limits a named labor-only area to its room and keeps ambiguous or project-wide requests closed', () => {
    const text = 'Labor only in the gym. Install one access point in the gym. Add one access point in the office.';
    const result = compile(text, [request('ap', 'Gym', [2]), request('ap', 'Office', [3])], {
      lines: [product('Display', 'Gym TV Wall', 'TV'), product('Display', 'Office', 'TV')],
    });
    expect(result.lines('Display')).toEqual([['Office', 1]]);
    expect(result.lines('AN-520-AP-I')).toEqual([['Office', 1]]);
    expect(laborOnlyRoom(text, 'Gym ceiling')).toBe(true);
    expect(laborOnlyRoom('The kitchen is labor only.', 'Kitchen')).toBe(true);
    for (const statement of [
      'Labor only.',
      'Labor-only throughout.',
      'Owner supplies all equipment.',
      'Labor only in several areas.',
      'All equipment supplied by the builder.',
    ]) {
      expect(suppliedEquipmentOnly(statement)).toBe(true);
      expect(compile(statement + ' Add a camera.', [request('camera', 'Office', [2])]).parts).toEqual([]);
    }
  });

  it('requires evidence of a physical destination for unfamiliar labor-only areas', () => {
    const restriction = 'Labor only in the conservatory. ';
    expect(suppliedEquipmentOnly(restriction)).toBe(true);
    expect(suppliedEquipmentOnly(restriction + 'Put that in the proposal.')).toBe(true);
    const text = restriction + 'Install the existing TV in the conservatory. Include a new display in the studio.';
    const result = compile(text, [], {
      lines: [product('Display', 'Conservatory', 'TV'), product('Display', 'Studio', 'TV')],
    });
    expect(result.lines('Display')).toEqual([['Studio', 1]]);
    expect(laborOnlyRoom(text, 'Conservatory TV Wall')).toBe(true);
    expect(laborOnlyRoom(text, 'Studio')).toBe(false);
    expect(suppliedEquipmentOnly('Labor only in the project. Include this in the project.')).toBe(true);
  });

  it('does not turn a speaker label, explicit negative or answered question into a global hold', () => {
    const text = '[00:00:01] Ben: The Den is labor only.';
    expect(suppliedEquipmentOnly(text)).toBe(false);
    expect(laborOnlyRoom(text, 'Den')).toBe(true);
    expect(laborOnlyRoom(text, 'Office')).toBe(false);
    expect(suppliedEquipmentOnly('This job is not labor only.')).toBe(false);
    expect(suppliedEquipmentOnly('Is this labor only? No, include equipment and materials.')).toBe(false);
    expect(
      suppliedEquipmentOnly('[00:02:01] Ben: Is this labor only?\n[00:02:02] Client: No, include equipment.'),
    ).toBe(false);
    expect(suppliedEquipmentOnly('Is this labor only?')).toBe(true);
    expect(suppliedEquipmentOnly('Is this labor only? Yes.')).toBe(true);
    expect(suppliedEquipmentOnly('[00:00:01] Ben: Labor only.')).toBe(true);
  });

  it.each([
    'Den is prewire only.',
    'Pre-wire only in the Den.',
    'The Den will be rough-in only.',
    'Only prewire the den.',
  ])('keeps accepted wiring and passive finishes when %s', (instruction) => {
    const speech =
      'Install an access point in the Den. ' +
      instruction +
      ' Install an access point in the Office. Run one Cat six cable to the den.';
    const route = {
      room: 'Den',
      status: 'new',
      locations: 1,
      cablesPerLocation: 1,
      access: 'attic',
      cuts: false,
      transition: false,
      path: '',
      endpoint: 'ap',
      evidence: 'Run one Cat six cable to the den.',
    } as const;
    const r = compile(
      speech,
      [request('ap', 'Den', [1]), request('ap', 'Office', [3]), request('dataWire', 'Den', [4])],
      {
        prewire: [route],
        lines: [
          product('TV', 'Den', 'TV'),
          product('Plate', 'Den', 'Brush Wall Plate'),
          product('J', 'Den', 'Cat6 Keystone Jack'),
        ],
      },
    );
    expect(r.lines('AN-520-AP-I')).toEqual([['Office', 1]]);
    expect(r.parts).toEqual(expect.arrayContaining(['Plate', 'J']));
    expect(r.parts).not.toContain('TV');
    expect(r.plan.prewire).toContainEqual(route);
    expect(prewireOnlyRoom(speech, 'Den')).toBe(true);
    expect(prewireOnlyRoom(speech, 'Office')).toBe(false);
  });

  it('keeps the other room and device types when a later change is missing from the selected excerpts', () => {
    const text =
      'Install an access point in the Den. Actually skip the access point in the Den. Install an access point in the Office. Add a camera in the Den. Install a TV in the office. Omit the TV in the office.';
    const r = compile(text, [request('ap', 'Den', [1]), request('ap', 'Office', [3]), request('camera', 'Den', [4])], {
      lines: [product('Display', 'Office', 'LED TV'), product('Display2', 'Den', 'TV')],
    });
    expect(r.lines('AN-520-AP-I')).toEqual([['Office', 1]]);
    expect(r.lines('UVC-G6-Turret-W')).toEqual([['Den', 1]]);
    expect(r.parts).not.toContain('Display');
    expect(r.parts).toContain('Display2');
    expect(declinedRoomPart(text, 'Office', { name: 'Television' })).toBe(true);
    expect(declinedRoomPart(text, 'Den', { name: 'Television' })).toBe(false);
  });

  it('keeps explicit reinstatements and reversals separate by room', () => {
    const speech =
      'Install an access point in the studio. Install an access point in the den. In the studio, skip the access point. Skip the den access point. Actually, put back the studio access point.';
    const r = compile(speech, [request('ap', 'Studio', [1, 5]), request('ap', 'Den', [2])]);
    expect(r.lines('AN-520-AP-I')).toEqual([['Studio', 1]]);
    expect(
      declinedRoomPart('Skip the access point in the den and keep the studio access point.', 'Studio', {
        name: 'Wireless Access Point',
      }),
    ).toBe(false);
    expect(
      declinedRoomPart('Skip the access point in the den and keep the studio access point.', 'Den', {
        name: 'Wireless Access Point',
      }),
    ).toBe(true);
  });

  it('does not convert an optional discussion or a narrower withdrawal into a room-wide cancellation', () => {
    for (const statement of [
      'Maybe the den is prewire only.',
      'The den is not prewire only.',
      'Prewire only for shades in the den.',
      'Skip the access point cable in the den.',
      'Omit the extra access point in the den.',
      'Do not skip the access point in the den.',
    ]) {
      const r = compile('Install an access point in the den. ' + statement, [request('ap', 'Den', [1])]);
      expect(r.lines('AN-520-AP-I')).toEqual([['Den', 1]]);
    }
    expect(passiveWiringPart({ name: '24 port patch panel' })).toBe(true);
    expect(passiveWiringPart({ name: 'TV wall mount' })).toBe(false);
    expect(passiveWiringPart({ name: 'Active extender with wall plate' })).toBe(false);
  });

  it('does not replace an unsupported requested model with a standard dependency', () => {
    const speech =
      'Install a network. Include a new rack. Install a camera. Specify a Custom900 recorder. Use a Custom800 router.';
    const r = compile(speech, [
      request('network', 'AV', [1]),
      request('rack', 'AV', [2]),
      request('camera', 'Front', [3]),
      request('recorder', 'AV', [4], 1, 'include', 'Custom900'),
      request('router', 'AV', [5], 1, 'include', 'Custom800'),
    ]);
    expect(r.parts.join(' ')).not.toMatch(/UNVR|HDD|AN-220-RT/);
  });

  it('keeps a commercial panel and its communicator together, without residential defaults', () => {
    const r = compile(
      'This is a commercial site. Include an alarm just inside shipping in the warehouse. Add the AT&T communicator. Skip the second screen.',
      [
        request('alarm', 'Warehouse - Shipping Door', [2]),
        request('cellular', 'Security', [3]),
        request('keypad', 'Reception', [4], 1, 'exclude'),
      ],
    );
    expect(r.lines('QC-PROA7PLUS-FA')).toEqual([['Warehouse - Shipping Door', 1]]);
    expect(r.lines('QC-PROLTE-A2')).toEqual(r.lines('QC-PROA7PLUS-FA'));
    expect(JSON.stringify(r.plan)).not.toMatch(/garage entry|primary bedroom|QC-PROWLTOUCH/i);
    const unknown = compile('Install a new alarm in this commercial space.', [request('alarm', 'Project', [1])]);
    expect(unknown.plan.openQuestions.join(' ')).toMatch(/control location/i);
    expect(JSON.stringify(unknown.plan)).not.toMatch(/garage entry|primary bedroom/i);
  });

  it('distinguishes shade integration, alarm controls and the reason for a cellular link', () => {
    const r = compile(
      "Use Control4 for the shades. Add a Honeywell alarm in the hall. We'll get an AT&T cellular communicator so you're not reliant on Wi-Fi. Include a second wireless touchscreen in the study. Skip the second keypad downstairs.",
      [
        request('alarm', 'Hall', [2]),
        request('cellular', 'Hall', [3]),
        request('keypad', 'Study', [4]),
        request('keypad', 'Downstairs', [5], 1, 'exclude'),
      ],
    );
    expect(r.lines('QC-PROLTE-A2')).toEqual([['Hall', 1]]);
    expect(r.lines('QC-PROWLTOUCH')).toEqual([['Study', 1]]);
    const ambiguous = compile('Install an alarm. Include a second Control4 touchscreen.', [
      request('alarm', 'Entry', [1]),
      request('keypad', 'Hall', [2]),
    ]);
    expect(ambiguous.parts).not.toContain('QC-PROWLTOUCH');
  });

  it('prices a supported recorder drive independently of a declined archive disk or later support visit', () => {
    const speech =
      'Install three cameras. Install a UNVR. Include one sixteen terabyte drive for motion recording. Exclude the computer hard drive. If you need help with the cameras six months from now, call us.';
    const rows = [
      request('camera', 'Gate', [1], 3),
      request('recorder', 'Plant Room', [2]),
      request('drive', 'Plant Room', [3]),
    ];
    const r = compile(speech, [...rows, request('drive', 'Computer', [4], 1, 'exclude')]);
    expect(r.lines('UACC-HDD-E-16TB')).toEqual([['Plant Room', 1]]);
    expect(r.plan.lines.find((l) => /HDD/.test(l.sku))?.laborHoursPerUnit).toBe(0);
    expect(r.plan.assumptions.join(' ')).toMatch(/62 days/);
    expect(r.proof.some((p) => p.quote.includes('sixteen terabyte'))).toBe(true);
    for (const room of ['Plant Room', 'Whole House'])
      expect(compile(speech, [...rows, request('drive', room, [4], 1, 'exclude')]).parts.join(' ')).not.toMatch(/HDD/);
  });

  it('keeps separately named overhead channels even in a room with front speakers', () => {
    const r = compile(
      'Include two D85s in the library. Put two D85s in the loft. Use four overhead D85s in the theater. Keep the existing ceiling speakers in the gym.',
      [
        request('ceilingSpeaker', 'Library', [1], 2, 'include', 'D85'),
        request('ceilingSpeaker', 'Loft', [2], 2, 'include', 'D85'),
        request('ceilingSpeaker', 'Theater', [3], 4, 'include', 'D85'),
        request('ceilingSpeaker', 'Gym', [4], 2, 'existing', 'D85'),
      ],
      { lines: [product('Fronts', 'Theater', 'Left and right in-wall speakers')] },
    );
    expect(r.lines('D85')).toEqual([
      ['Library', 2],
      ['Loft', 2],
      ['Theater', 4],
    ]);
    expect(r.lines('Fronts')).toEqual([['Theater', 1]]);
    expect(
      compile('Include two D87s in the loft.', [request('ceilingSpeaker', 'Loft', [1], 2, 'include', 'D85')]).parts,
    ).toEqual([]);
  });

  it('keeps tentative equipment, rejected accessories and unsupported speaker models off the invoice', () => {
    const r = compile(
      'Maybe add two cameras. One at each entrance. Install an alarm. We might add a cellular communicator. Include a pair of D87 ceiling speakers.',
      [
        request('camera', 'Front', [1, 2], 2),
        request('alarm', 'Hall', [3]),
        request('cellular', 'Hall', [4]),
        request('ceilingSpeaker', 'Dining', [5], 2, 'include', 'D85'),
      ],
    );
    expect(r.parts).not.toContain('UVC-G6-Turret-W');
    expect(r.parts).not.toContain('QC-PROLTE-A2');
    expect(r.parts).not.toContain('D85');
    expect(r.plan.finished).toBe(false);
  });

  it('reconciles one matching AP route without erasing a different endpoint in that room', () => {
    const route = {
      room: 'Hall',
      status: 'unknown',
      locations: 1,
      cablesPerLocation: 1,
      access: 'attic',
      cuts: false,
      transition: false,
      path: '',
      evidence: 'There is a run here.',
    } as const;
    const r = compile(
      'Reuse the existing Cat six cable for the access point.',
      [request('dataWire', 'Hall', [1], 1, 'existing')],
      {
        prewire: [
          { ...route, endpoint: 'ap' },
          { ...route, endpoint: 'camera' },
        ],
      },
    );
    expect(r.plan.prewire).toMatchObject([
      { endpoint: 'ap', status: 'reuse', access: 'attic' },
      { endpoint: 'camera', status: 'unknown' },
    ]);
  });

  it('uses stated room conditions for a tilt without assuming every outdoor place name is protected', () => {
    const order = 'Include one Sanus premium tilt mount in the Garden Room.';
    const rows = [request('tiltMount', 'Garden Room', [1])];
    for (const scope of ['The Garden Room is climate controlled.', 'Our Garden Room stays air conditioned year-round.']) {
      const r = compile(order + ' ' + scope, rows);
      expect(r.lines('SAN-VDLT17-B1')).toEqual([['Garden Room',1]]);
      expect(r.plan.openQuestions.join(' ')).toMatch(/VESA/);
    }
    for (const scope of ['', 'Is the Garden Room air conditioned?', 'The Garden Room may get air conditioning.',
      'The Garden Room is not indoors.', 'The Garden Room Annex is climate controlled.',
      'The Garden Room is air conditioned. Mount it on the outside of the Garden Room.',
      'The Garden Room is indoors if we put windows in.', 'The Garden Room is air conditioned but open to rain.'])
      expect(compile(order + ' ' + scope, rows).parts,scope).not.toContain('SAN-VDLT17-B1');
  });

  it('requires an actual tilt choice and size to override a rejected arm', () => {
    const rows = [request('tiltMount', 'Gym', [1, 2, 3])];
    const r = compile(
      "This is my fifty inch display. I wouldn't do the full motion here. Use the Sanus 4D Premium Tilt.",
      rows,
    );
    expect(r.lines('SAN-VDLT17-B1')).toEqual([['Gym', 1]]);
    expect(r.plan.openQuestions.join(' ')).toMatch(/VESA/);
    for (const speech of [
      'It is a fifty inch display. We want full motion. A Sanus tilt is also available.',
      'It is a TV. No full motion. Use a Sanus tilt.',
      'It is a fifty inch display. No full motion. Skip the Sanus tilt.',
    ])
      expect(compile(speech, rows).parts).not.toContain('SAN-VDLT17-B1');
  });
});

describe('rack, power and network assemblies', () => {
  it('counts live registers once and holds the management connection when it exceeds reserve', () => {
    const speech =
      'Install a new UniFi network. Use a Pro Max twenty-four port PoE switch. Add a six outlet WattBox. Install a rack.';
    const r = compile(
      speech,
      [
        request('network', 'Closet', [1]),
        request('switch', 'Closet', [2]),
        request('power', 'Closet', [3]),
        request('rack', 'Closet', [4]),
      ],
      {
        prewire: [
          {
            room: 'Checkout',
            status: 'new',
            endpoint: 'data',
            locations: 17,
            cablesPerLocation: 1,
            access: 'open',
            cuts: false,
            transition: false,
            path: '',
            evidence: 'One at each register.',
          },
        ],
      },
    );
    expect(r.parts).toContain('USW-Pro-Max-24-PoE');
    expect(r.plan.assumptions.join(' ')).toContain('17 extra drops');
    expect(r.plan.openQuestions.join(' ')).toContain('spare gateway LAN port');
    expect(r.plan.finished).toBe(false);
  });

  it('honors a separate switch and spoken rack and power sizes without reusing a contractor device', () => {
    const speech =
      'The builder supplies their own switch. Install our twenty-four port Araknis PoE switch. Install a Strong twenty-one U floor rack. Include a twelve-outlet WattBox.';
    const rows = [
      request('switch', 'Controls', [1], 1, 'others'),
      request('switch', 'IT Closet', [2]),
      request('rack', 'IT Closet', [3]),
      request('power', 'IT Closet', [4]),
    ];
    const r = compile(speech, rows);
    expect(r.parts).toEqual(
      expect.arrayContaining(['AN-220-SW-R-24-POE', 'SR-FS-SYSTEM-DC-21U', 'WB-800-IPVM-12']),
    );
    expect(r.parts).not.toContain('WB-800-IPVM-6');
    expect(r.parts).not.toContain('WB-800-FP');
    expect(r.plan.openQuestions.join(' ')).toContain('5U free');
    const out = compile(speech, rows, {}, /SR-FS-SYSTEM-DC-21U|WB-800-IPVM-12/);
    expect(out.parts.join(' ')).not.toMatch(/SR-WM|SR-FS|WB-800/);
  });

  it('preserves a named Pro Max and adds requested trims to a retained rack, without buying new vents', () => {
    const speech =
      'Install a UniFi network. Use a Pro Max twenty-four port PoE switch. Reuse the rack in the office. Include cable bars, our panel, and a six outlet WattBox with the display.';
    const rows = [
      request('network', 'Office', [1]),
      request('switch', 'Office', [2]),
      request('rack', 'Office', [3], 1, 'existing'),
      request('power', 'Office', [4]),
      request('faceplate', 'Office', [4]),
      request('customPanel', 'Office', [4]),
    ];
    const r = compile(speech, rows);
    expect(r.parts).toEqual(
      expect.arrayContaining([
        'USW-Pro-Max-24-PoE',
        'WB-800-IPVM-6',
        'WB-800-FP',
        'RP1U-BLANK-CE',
        'SR-LACEBAR-H-OFF2',
      ]),
    );
    expect(r.parts.join(' ')).not.toMatch(/SR-VENT|SR-WM|SR-FS|0E-WMR|USW-Pro-24/);
    const out = compile(speech, rows, {}, /USW-Pro-Max-24/i);
    expect(out.parts.join(' ')).not.toMatch(/USW-/);
    expect(out.plan.finished).toBe(false);
  });
});
