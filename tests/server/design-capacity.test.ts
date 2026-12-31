import { describe, expect, it } from 'vitest';
import { splitQuoteAssumptions } from '@shared/proposals/proposal-text';
import { rackCapacity, sonosShelfReviews, switchCapacity } from '../../server/proposals/consultations/design-capacity';

const item = (sku: string, quantity = 1) => ({ sku, quantity });
const sixteen = 'AN-220-SW-R-16-POE';
const twentyFour = 'AN-220-SW-R-24-POE';
const field = [
  item('AN-520-AP-I', 5),
  item('AN-520-AP-O'),
  item('UVC-G6-Turret-W', 2),
  item('UVC-G6-Entry'),
  item('UACC-Camera-JB-W', 2),
  item('UACC-HDD-E-8TB'),
];
const core = [item('AN-220-RT'), item(twentyFour), item('UNVR')];
const rack = [...core, item('WB-800-IPVM-6'), item('RP1U-BLANK-CE'), item('SR-LACEBAR-H-OFF2')];

describe('copper and PoE sizing', () => {
  it('upsizes on power even when the number of plugs fits a 16-port switch', () => {
    const demand = switchCapacity([...field, ...rack], { wattBox: true });
    expect(demand).toMatchObject({
      ports: 12,
      poePorts: 9,
      poeWatts: 132.68,
      budgetWatts: 159.22,
      sku: twentyFour,
      issues: [],
    });
    expect(demand.summary).toContain('1 uplink');
    expect(demand.summary).toContain('159.22/190 W');
    expect(switchCapacity([...field, ...core], { wattBox: true })).toEqual(demand);
    expect(switchCapacity(field, { requested: sixteen }).sku).toBeNull();
  });
  it('counts additional data drops, the managed power unit, wired sources and one router uplink', () => {
    const lines = [item('C4-CORE3'), item('SONOS-Port'), item('AN-220-RT'), item('WB-800-IPVM-12')];
    expect(switchCapacity(lines, { extraDrops: 6 })).toMatchObject({ ports: 10, poePorts: 0, sku: sixteen });
    expect(switchCapacity(lines, { extraDrops: 7 }).sku).toBe(twentyFour);
    expect(switchCapacity(lines, { extraDrops: 21 }).sku).toBeNull();
  });
  it('respects explicit sizes and declines unsupported switches and unsafe loads', () => {
    expect(switchCapacity([], { requested: 'A 24-port switch' }).sku).toBe(twentyFour);
    expect(switchCapacity([], { requested: '16 port', extraDrops: 16 }).sku).toBeNull();
    for (const requested of ['8-port switch', 'AN-220-SW-R-44-POE', 'non PoE'])
      expect(switchCapacity([], { requested }).sku).toBeNull();
    expect(switchCapacity([item('AN-820-AP-I', 7)])).toMatchObject({ sku: null, ports: 8 });
    const wifi7 = switchCapacity([item('AN-530-AP-I')]);
    expect(wifi7.sku).toBeNull();
    expect(wifi7.issues.join(' ')).toContain('60 W');
  });
  it('distinctly prices each endpoint profile and holds unknown PoE models', () => {
    expect(switchCapacity([item('UVC-G6-Pro-Turret'), item('AN-320-AP-I'), item('C4-T4IW10-BL')])).toMatchObject({
      ports: 4,
      poePorts: 3,
      poeWatts: 43.28,
      sku: sixteen,
    });
    const unknown = switchCapacity([item('UVC-unlisted'), item('UVC-G6-Entry')]);
    expect(unknown).toMatchObject({ sku: null, ports: 3, poePorts: 2, poeWatts: 16 });
    expect(unknown.issues).toEqual(['Missing PoE specification for UVC-UNLISTED.']);
  });
  it('reserves a powered in-wall panel without inventing a rating or certifying the requested switch', () => {
    const lines = [
      item('AN-520-AP-I', 4), item('AN-520-AP-O'), item('C4-T5IW8-WH'), item('C4-T5IW8-BACKBOX'),
      item('C4-CORE3'), item('WB-800-IPVM-12'),
    ];
    const options = { requested: twentyFour, catalog: [item(twentyFour)], extraDrops: 6, rackLinks: 3 };
    const demand = switchCapacity(lines, options);
    expect(demand).toMatchObject({
      sku: null, reviewSku: twentyFour, ports: 18, poePorts: 6, poeWatts: 76.4, budgetWatts: 91.68,
      issues: ['Missing PoE specification for C4-T5IW8-WH.'],
    });
    expect(demand.summary).toContain('18/24 ports (6 PoE, 5 LAN, 6 extra drops, 1 uplink)');
    const note = '• Network · Bring your login to the walkthrough.';
    expect(splitQuoteAssumptions('• ' + demand.summary + '\n' + note)).toEqual({
      engineering: ['• ' + demand.summary], customer: note,
    });
    const over = switchCapacity(lines, { ...options, extraDrops: 7 });
    expect(over.reviewSku).toBeUndefined();
    expect(over.issues.join(' ')).toContain('allows 18');
    expect(switchCapacity(lines, { ...options, requested: '24 ports' }).reviewSku).toBeUndefined();
    expect(switchCapacity(lines, { ...options, catalog: [] }).reviewSku).toBeUndefined();
    expect(switchCapacity([item('UVC-unlisted')], options).reviewSku).toBeUndefined();
    expect(switchCapacity([...lines, item('UVC-unlisted')], { ...options, extraDrops: 6 }).reviewSku).toBeUndefined();
  });
  it('counts management LANs once and requires both to move before the 24-port commercial plan fits', () => {
    const options = {
      requested: 'USW-PRO-MAX-24-POE (400W)', brand: 'UniFi' as const, extraDrops: 5, wattBox: true,
    };
    const lines = [item('UDM-Pro'), item('UNVR'), item('U7-PRO', 3), item('UVC-G6-Turret-W', 7), item('UVC-G6-Entry')];
    const managed = [...lines, item('UPS 2U'), item('WB-800-IPVM-6')];
    expect(switchCapacity(managed, options)).toMatchObject({
      sku: null, ports: 20, poePorts: 11, poeWatts: 166.5, budgetWatts: 199.8,
    });
    expect(switchCapacity(lines, options)).toMatchObject({ sku: null, ports: 19 });
    expect(switchCapacity(lines, { ...options, wattBox: false })).toMatchObject({ ports: 18, issues: [] });
  });
});

describe('wall rack selection using Rack Builder geometry', () => {
  it('reserves the 2U Amp bay without creating an automatic receiver shelf charge', () => {
    const pair = item('Sonos-Amp', 2);
    expect(rackCapacity([pair])).toMatchObject({ devices: 2, occupied: 3, vents: 1, shelves: 0, issues: [] });
    expect(rackCapacity([pair, item('656747375453')])).toMatchObject({ occupied: 3, vents: 1, shelves: 0, issues: [] });
    expect(rackCapacity([pair, item('SR-SHELF-FIXED-2U-9D')])).toMatchObject({ occupied: 3, shelves: 0, issues: [] });
    expect(rackCapacity([item('4S-AMPLTIUS1BLK'), item('4S-RKMTAWW1BLK')]))
      .toMatchObject({ devices: 1, occupied: 3, shelves: 0, issues: [] });
    expect(rackCapacity([pair, item('DEN-AVR-X2800H')])).toMatchObject({ shelves: 1, issues: [] });
    expect(rackCapacity([pair, item('DEN-AVR-X2800H'), item('SR-SHELF-2U')])).toMatchObject({ shelves: 0 });
  });

  it('credits bundled shelves, single and dual mounts, and protects receiver space in the same rack', () => {
    const frame = item('SR-FS-SYSTEM-DC-27U');
    const amp = item('SONOS-AMP', 10);
    const single = { ...item(''), manufacturer: 'Sonos', model: 'Amp Rack Mount' };
    const avr = item('AVR-S970H');
    expect(sonosShelfReviews([frame, amp])).toEqual([]);
    expect(sonosShelfReviews([frame, amp, avr, item('4S-RKMTAWW1BLK')])[0]).toContain('1 × Strong');
    expect(sonosShelfReviews([frame, amp, avr, single, item('NO-SONOSAMP2')])).toEqual([]);
    expect(sonosShelfReviews([frame, { ...amp, quantity: 11 }, single])).toEqual([]);
    expect(sonosShelfReviews([item('SR-WMS-12U'), item('Sonos-Amp', 2), item('SR-SHELF-FIXED-2U-9D')])).toEqual([]);
    expect(sonosShelfReviews([frame, item('4S-AMPLTIUS1BLK', 12)])).toEqual([]);
  });
  it('counts overlapping rear hardware once and preserves the 20% boundary across front panel options', () => {
    const size = rackCapacity([...field, ...rack], { customPanel: true });
    expect(size).toMatchObject({ sku: 'SR-WM-10U', devices: 4, occupied: 8, vents: 2, vents2: 1, issues: [] });
    expect(size.summary).toContain('2U empty (20%)');
    const withDisplay = rackCapacity([...rack, item('WB-800-FP')], { customPanel: true });
    expect(withDisplay).toMatchObject({ sku: 'SR-WMS-12U', occupied: 9, vents: 2, vents2: 1, issues: [] });
    expect(withDisplay.summary).toContain('3U empty (25%)');
  });
  it('keeps rack size independent of vent inventory, counts 2U power, permits a larger requested frame', () => {
    const devices = [...core, item('WB-800-IPVM-12')];
    const result = rackCapacity(devices, { customPanel: true, useTwoUnitVents: false });
    expect(result).toMatchObject({ sku: 'SR-WMS-12U', occupied: 9, vents: 5, vents2: 0 });
    expect(rackCapacity(devices, { requested: 'SR-WMS-18U' }).sku).toBe('SR-WMS-18U');
    expect(rackCapacity([...devices, item('WB-800-FP')]).sku).toBe('SR-WMS-18U');
    expect(rackCapacity(devices, { requested: '0E-WMR8RMS' }).sku).toBeNull();
  });
  it('selects a smaller wall rack when the equipment and reserve both fit', () => {
    expect(
      rackCapacity([item('AN-220-RT'), item(sixteen), item('WB-800-IPVM-6')], { customPanel: true }),
    ).toMatchObject({ sku: '0E-WMR8RMS', occupied: 6 });
  });
  it('withholds an ungrounded fit for unknown hardware, missing power model or over-capacity', () => {
    expect(rackCapacity([item('AVR-UNKNOWN')]).sku).toBeNull();
    expect(rackCapacity(core, { existingPower: true }).sku).toBeNull();
    expect(rackCapacity([...core, item('WB-800-FP')]).sku).toBeNull();
    expect(rackCapacity([item('UNVR', 9)]).sku).toBeNull();
  });
});

it('uses exact price-list aliases and escalates for occupied copper and PoE tier', () => {
  const catalog = ['USW-16-POE (42W)', 'USW-Pro-24-POE', 'USW-48-POE (195W)', 'USW-Pro-48-POE'].map((sku) => item(sku));
  const brand = 'UniFi' as const;
  const pick = (extraDrops: number) => switchCapacity([], { extraDrops, brand, catalog }).sku;
  expect([9, 10, 17, 18, 37, 38].map(pick)).toEqual([
    catalog[0].sku,
    catalog[1].sku,
    catalog[1].sku,
    catalog[2].sku,
    catalog[2].sku,
    null,
  ]);
  expect(switchCapacity([item('E7')], { brand, catalog }).sku).toBe(catalog[1].sku);
});

describe('rack-mounted audio equipment', () => {
  it.each(['LEA-CONNECT-354','CS168','LEA-CONNECT-168D'])('reserves a deep enclosure and amplifier ventilation for %s',sku=>{
    const result=rackCapacity([item(sku)],{enclosed:true});
    expect(result).toMatchObject({sku:'SR-WMS-12U',devices:1,issues:[]});
    expect(result.occupied).toBeGreaterThanOrEqual(1);
    expect(rackCapacity([item(sku)],{requested:'0E-WMR8RMS'}).sku).toBeNull();
  });
  it('counts wireless receivers and the shelf independently of the speaker layout',()=>{
    const pair = rackCapacity([item('SLXD24/B58-H55',2)]);
    const dual = rackCapacity([item('SLXD14D-H55')]);
    expect(pair.occupied).toEqual(dual.occupied);
    expect(pair.devices).toBe(2);
    const audio = rackCapacity([item('SONOS-PORT'), item('CS168'), item('SLXD14D-H55')], {enclosed:true});
    expect(audio.devices).toBe(3);
    expect(audio.sourceShelves.get('SR-SHELF-FIXED-1U')).toBe(1);
    expect(rackCapacity([{...item('LEA-CONNECT-UNLISTED'),name:'Amplifier'}]).sku).toBeNull();
  });
});
