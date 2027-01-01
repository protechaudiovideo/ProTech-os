import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import type { RackDoc, DeviceSpec } from '@shared/rackbuilder-rules';
import { editWiringLabel, loadSummary, panelSockets, planWiring, socketRows, swapWiring, type RackEndpoint } from '@shared/rack-wiring';
import { drawWiring, wiringLabels } from '../../server/rackbuilder/lib/wiring-print';

function device(id: string, model: string, fields: Partial<DeviceSpec> = {}): DeviceSpec {
  return { id, model, manufacturer: null, category: null, ru: 1, depthIn: 12, width: 'full', weightLb: null, watts: 20,
    btuOverride: null, poeDrawW: null, poeBudgetW: null, networkPorts: null, outletCount: null, ...fields };
}
function rack(...devices: DeviceSpec[]): [RackDoc, Map<string, DeviceSpec>] {
  return [{ version: 1, rack: { id: 'rack', heightU: 42, depthIn: 20, type: 'floor', name: 'Equipment Room' },
    devices: devices.map(({ id, model }, i) => ({ id, modelId: id, sourceKey: id, name: model, uBottom: 42 - i })) },
    new Map(devices.map(d => [d.id, d]))];
}
function endpoint(sourceKey: string, location: string | null, name = 'IP Camera', poeDrawW: number | null = 8): RackEndpoint {
  return { sourceKey, name, model: name, location, poeDrawW, manufacturer: null, category: null };
}
const wb = device('wb', 'WB-800-IPVM-12', { manufacturer: 'WattBox' });
const sw = device('sw', 'AN-220-SW-R-24-POE', { manufacturer: 'Araknis Networks' });
const cam1 = endpoint('west', 'West Side'), cam2 = endpoint('east', 'Driveway');
const tv = { ...endpoint('tv', 'Living Room', '65" OLED TV', null), manufacturer: 'Samsung' };

describe('rack wiring', () => {
  it('reserves separate PoE feeds for the three rack encoders and only the control link on a matrix', () => {
    const [doc, specs] = rack(wb, sw, device('enc', 'MC-TX1-RACK'), device('matrix', 'UHD48-EX230-K'));
    const plan = planWiring(doc, specs, []);
    const ports = plan.panels.find(p => p.kind === 'network')!.sockets;
    const outlets = plan.panels.find(p => p.kind === 'power')!.sockets;
    const channels = ports.filter(s => s.sourceKey?.startsWith('enc'));
    expect(channels.map(s => s.sourceKey)).toEqual(['enc', 'enc:B', 'enc:C']);
    expect(channels.map(s => s.watts)).toEqual([15.4, 15.4, 15.4]);
    expect(ports.filter(s => s.sourceKey === 'matrix')).toHaveLength(1);
    expect(outlets.some(s => s.sourceKey?.startsWith('enc'))).toBe(false);
    expect(outlets.some(s => s.sourceKey === 'matrix')).toBe(true);
    expect(planWiring(doc, specs, [], plan).panels).toEqual(plan.panels);
  });
  it('keeps modem WAN, remote volume sockets and driver software off the LAN', () => {
    const [doc, specs] = rack(wb, sw, device('cable', 'UCI', { manufacturer: 'UniFi', networkPorts: 1 }),
      device('mixer', 'CSMA 2120'), device('hub', 'OVRC-300-PRO'));
    const plan = planWiring(doc, specs, [endpoint('driver', 'Room', 'OREI UHD48-EX230-K software driver', null),
      endpoint('hub', 'Room', 'OvrC Pro Lifetime License + Gigabit Hub', null)]);
    const ports = plan.panels.find(p => p.kind === 'network')!.sockets;
    expect(ports.filter(s => s.sourceKey === 'hub')).toHaveLength(1);
    expect(ports.some(s => ['driver', 'mixer', 'cable'].includes(s.sourceKey!))).toBe(false);
  });
  it('excludes passive panels and mounting frames even when old imports claim they have network ports', () => {
    const parts = ['Rack Mount for USW-Ultra', 'UACC-Rack-Panel-Patch-Blank-24', 'WP-BPP-24', 'RK-BGP1U',
      'SR-BLNK-1U', 'SR-BLNK-3U', 'Middle Atlantic U1', 'RP1U-BLANK-CE'];
    const items = parts.map(model => device(model, model, { category: 'networking', networkPorts: 24, watts: null }));
    const { panels, warnings } = planWiring(...rack(sw, wb, ...items), [
      { ...endpoint('sw', 'Rack', sw.model, null), networkClients: [{ number: 3, sourceKey: 'WP-BPP-24', label: 'Old patch panel', watts: 0 }] },
      endpoint('spare', 'Rack', '24-port Ethernet patch panel', null),
      endpoint('ears', 'Rack', 'C4-CORE1-RMK', null),
    ]);
    expect(panels.map(p => p.deviceId)).toEqual(['sw', 'wb']);
    expect(panels[0].sockets.filter(s => s.sourceKey).map(s => s.sourceKey)).toEqual(['wb']);
    expect(panels[1].sockets.filter(s => s.sourceKey).map(s => s.sourceKey)).toEqual(['sw']);
    expect(warnings).toEqual([]);
  });

  it('keeps Luxul console and shared fiber ports out of the 18 numbered rear jacks', () => {
    const plan = planWiring(...rack(device('lux', 'AMS-1816P')), [cam1]);
    const panel = plan.panels[0];
    expect(panel).toMatchObject({ face: 'Rear', budgetW: 185, usedW: 8 });
    expect(panel.sfp).toBeUndefined();
    expect(socketRows(panel).map(row => row.map(s => s.number))).toEqual([[1,3,5,7,9,11,13,15,17],[2,4,6,8,10,12,14,16,18]]);
    expect(panel.sockets.slice(0, 16).every(s => s.poeMaxW === 30)).toBe(true);
    expect(panel.sockets.slice(16).every(s => !s.poeMaxW)).toBe(true);
    expect(panel.sockets[17].reserved).toBe(true);
    expect(swapWiring(plan, { deviceId: 'lux', from: 1, to: 17 })).toBeNull();
    expect(plan.warnings.join(' ')).toContain('RJ45 or SFP');
  });

  it('uses all eight rear compact Araknis ports within a 65 W budget, excluding the two SFP uplinks', () => {
    const loads = [30, 30, 6].map((w, i) => endpoint('cam' + i, 'Camera ' + i, 'IP Camera', w));
    const { panels, warnings } = planWiring(...rack(device('compact', 'AN-210-SW-C-8-POE')), loads);
    expect(panels[0]).toMatchObject({ face: 'Rear', sfp: 2, budgetW: 65, usedW: 60 });
    expect(socketRows(panels[0]).map(row => row.length)).toEqual([8]);
    expect(panels[0].sockets.every(s => s.poeMaxW === 30)).toBe(true);
    expect(warnings.join(' ')).toContain('no available PoE port');
  });

  it.each([
    ['USW-48-POE', 195, [32, 32, 32, 0, 0, 0]],
    ['USW-Pro-48-POE', 600, [32, 32, 32, 32, 60, 60]],
    ['USW-Pro-Max-48-POE', 720, [32, 64, 64, 32, 64, 64]],
    ['USW-Pro-XG-48-POE (1080W)', 972, [90, 90, 90, 90, 90, 90]],
  ] as const)('uses the actual 48-port banks and US supply budget for %s', (model, budgetW, limits) => {
    const panel = planWiring(...rack(device('u', model, { poeBudgetW: 1080 })), []).panels[0];
    expect(panel).toMatchObject({ face: 'Front', budgetW, sfp: 4 });
    expect(panel.sockets).toHaveLength(48);
    expect([24, 25, 32, 33, 41, 48].map(n => panel.sockets[n - 1].poeMaxW ?? 0)).toEqual(limits);
  });

  it('keeps renamed power and network connections separate across swaps, reassignment and reset', () => {
    const player = device('a', 'Apple TV');
    const [doc, specs] = rack(sw, wb, player);
    const initial = planWiring(doc, specs, []);
    const network = initial.panels[0].sockets.find(s => s.sourceKey === 'a')!;
    const power = initial.panels[1].sockets.find(s => s.sourceKey === 'a')!;
    const edited = editWiringLabel(initial, { deviceId: sw.id, number: network.number, label: 'Theater LAN' })!;
    const both = editWiringLabel(edited, { deviceId: wb.id, number: power.number, label: 'Theater AC' })!;
    const moved = swapWiring(both, { deviceId: sw.id, from: network.number, to: 9 })!;
    const rebuilt = planWiring(doc, specs, [], moved);
    expect(rebuilt.panels[0].sockets[8]).toMatchObject({ sourceKey: 'a', label: 'Theater LAN', autoLabel: network.label });
    expect(rebuilt.panels[0].sockets[network.number - 1]).not.toHaveProperty('autoLabel');
    expect(rebuilt.panels[1].sockets[power.number - 1]).toMatchObject({ ...power, label: 'Theater AC', autoLabel: power.label });
    expect(wiringLabels(rebuilt).map(l => l.lines[0])).toEqual(expect.arrayContaining(['Theater AC', 'Theater LAN']));
    const [next, otherSpecs] = rack({ ...sw, id: 'new-switch' }, wb, player);
    next.rack.name = 'Den';
    const changed = planWiring(next, otherSpecs, [], rebuilt);
    const reassigned = changed.panels[0].sockets.find(s => s.sourceKey === 'a')!;
    expect(reassigned).toMatchObject({ label: 'Theater LAN', autoLabel: 'Apple TV – Den' });
    const reset = editWiringLabel(changed, { deviceId: 'new-switch', number: reassigned.number, label: null })!;
    const reloaded = planWiring(next, otherSpecs, [], reset);
    expect(reloaded.panels[0].sockets[reassigned.number - 1].label).toBe('Apple TV – Den');
    expect(reloaded.panels[0].sockets[reassigned.number - 1]).not.toHaveProperty('autoLabel');
    expect(initial.panels[0].sockets[network.number - 1].label).toBe('Apple TV – Equipment Room');
  });

  it('does not turn a renamed spare or uplink into an assignment or relabel a new occupant', () => {
    const [doc, specs] = rack(sw);
    const initial = planWiring(doc, specs, []);
    const spare = editWiringLabel(initial, { deviceId: sw.id, number: 1, label: 'Future AP' })!;
    const reserved = editWiringLabel(spare, { deviceId: sw.id, number: 24, label: 'Gateway' })!;
    const reloaded = planWiring(doc, specs, [], reserved);
    expect(reloaded.panels[0].usedW).toBe(0);
    expect(reloaded.panels[0].sockets[0]).toEqual({ number: 1, label: 'Future AP', autoLabel: 'Spare', poeMaxW: 30 });
    expect(reloaded.panels[0].sockets[23]).toMatchObject({ reserved: true, label: 'Gateway', autoLabel: 'Reserved uplink' });
    const filled = planWiring(doc, specs, [cam1], reloaded);
    expect(filled.panels[0].sockets[0]).toMatchObject({ label: 'Camera – West Side', sourceKey: 'west', watts: 8 });
    expect(filled.panels[0].sockets[0]).not.toHaveProperty('autoLabel');
    expect(swapWiring(filled, { deviceId: sw.id, from: 1, to: 24 })).toBeNull();
  });

  it('uses the physical socket order, distinguishes identical units by room and keeps field devices off rack AC', () => {
    const [doc, specs] = rack(sw, wb, device('r', 'AN-220-RT'), device('a', 'Apple TV'), device('v', 'SR-VENT-1U'),
      device('s', 'Strong Shelf'), device('b', 'ProTech branded panel'), device('u', 'UPS'));
    const { panels } = planWiring(doc, specs, [cam1, tv, cam2, endpoint('m', 'Home', 'TV mount', null),
      endpoint('w', 'Home', 'Wireless Camera', null), endpoint('a', 'Theater', 'Apple TV', null)]);
    const [network, power] = panels;
    expect(network).toMatchObject({ face: 'Rear', usedW: 16, sfp: 2, budgetW: 190 });
    expect(network.sockets.map(s => s.label)).toEqual(expect.arrayContaining(['Camera – West Side', 'Camera – Driveway', 'Samsung TV – Living Room', 'Apple TV – Theater']));
    expect(panelSockets(network).filter(s => s.sourceKey).map(s => s.sourceKey).sort()).toEqual(['a', 'east', 'r', 'tv', 'wb', 'west']);
    expect(network.sockets[23].reserved).toBeUndefined();
    expect(network.sfpSockets?.[0]).toMatchObject({ number: 25, reserved: true, sourceKey: 'r', pairedPort: 'lan-1' });
    expect(socketRows(network)[0].map(s => s.number)).toEqual([1,3,5,7,9,11,13,15,17,19,21,23]);
    expect(power.budgetW).toBe(1440);
    expect(socketRows(power).map(row => row.map(s => s.number))).toEqual([[1,2,3,4,5,6],[7,8,9,10,11,12]]);
    expect(power.sockets.filter(s => s.sourceKey).map(s => s.sourceKey)).toEqual(['sw','r','a']);
    expect(wiringLabels({ panels, warnings: [] }).some(l => l.lines.includes('Camera - West Side'))).toBe(true);
  });
  it('retains changes through reorder, blocks uplinks, out-of-range and incompatible swaps', () => {
    const [doc, specs] = rack(device('u', 'USW-16-POE'), wb);
    const p = planWiring(doc, specs, [cam1,cam2,tv]);
    const change = (to: number) => swapWiring(p, { deviceId: 'u', from: 1, to });
    for (const to of [0,1,9,16,17]) expect(change(to)).toBeNull();
    const moved = change(8)!;
    expect(moved.panels[0].sockets[7].sourceKey).toBe('west');
    expect(p.panels[0].sockets[0].sourceKey).toBe('west');
    const rebuilt = planWiring(doc, specs, [tv,cam2,cam1], moved);
    expect(rebuilt.panels[0].sockets).toEqual(moved.panels[0].sockets);
    expect(swapWiring(rebuilt, { deviceId: 'u', from: 2, to: 8 })!.panels[0].sockets[7].sourceKey).toBe('east');
  });
  it('checks PoE port capability and aggregate budget across multiple switches', () => {
    const [doc, specs] = rack(device('us', 'USW-16-POE'), device('pro', 'USW-Pro-24-POE'));
    const { panels, warnings } = planWiring(doc, specs, [
      endpoint('x', 'Roof', 'Access Point', 61), endpoint('y', 'Pool', 'Access Point', 40),
      endpoint('z', 'Den', 'Access Point', 30), endpoint('t', 'Kitchen', 'Access Point', 20)]);
    expect(panels[0].usedW).toBe(30);
    expect(panels[1].usedW).toBe(60);
    expect(panels[1].sockets[16].sourceKey).toBe('y');
    expect(warnings.some(w => w.includes('Roof') && w.includes('PoE'))).toBe(true);
  });
  it('uses dedicated recorder ports only for cameras and reserves the recorder LAN connection', () => {
    const [doc, specs] = rack(device('rec', 'LUM-221-NVR-8CH-4T'), sw, wb);
    const { panels } = planWiring(doc, specs, [cam1,cam2,tv,endpoint('ap','Dining','Access Point')]);
    expect(panels[0].sockets.filter(s => s.sourceKey).map(s => s.sourceKey)).toEqual(['west','east']);
    expect(panels[1].sockets.filter(s => s.sourceKey).map(s => s.sourceKey).sort()).toEqual(['ap','rec','tv','wb']);
  });
  it('spills across power units and calls out overloads, unidentified draws and unknown rooms', () => {
    const [doc, specs] = rack(wb, device('six', 'WB-800-IPVM-6'), device('big','Amp',{watts:1500}), device('small','Amp',{watts:1000}),
      device('small2','Amp',{watts:600}), device('unknown','Amp',{watts:null}), sw);
    const { panels, warnings } = planWiring(doc, specs, [endpoint('camera',null,'Camera',null)]);
    expect(panels[0].usedW).toBe(1020);
    expect(panels[1].usedW).toBe(600);
    expect(panels[1].sockets).toHaveLength(6);
    expect(warnings.join(' ')).toMatch(/no available outlet/);
    expect(warnings.join(' ')).toMatch(/unknown/);
    expect(warnings.join(' ')).toMatch(/Location needed/);
    expect(warnings.join(' ')).toMatch(/15 W/);
  });
  it('keeps duplicate names distinct and refuses to silently overfill a plain switch', () => {
    const [doc, specs] = rack(device('net', 'Switch', {networkPorts:3}));
    const { panels, warnings } = planWiring(doc, specs, [tv,{...tv,sourceKey:'tv2'},{...tv,sourceKey:'tv3'},cam1]);
    expect(panels[0].sockets.map(s => s.label)).toEqual(['Samsung TV – Living Room 1','Samsung TV – Living Room 2','Reserved uplink']);
    expect(warnings.join(' ')).toMatch(/no available network port/);
    expect(warnings.join(' ')).toMatch(/no available PoE/);
  });
  it('matches rear-facing strip numbering and the UniFi face layouts, honors a lower installed PDU limit', () => {
    const { panels, warnings } = planWiring(...rack(
      device('pdu', 'WB-100-RSW-8 Rack Mount Power Strip', { powerCapacityW: 40 }),
      device('u', 'USW-16-POE'),
      device('v', 'USW-Pro-Max-24-POE'),
      device('a', 'Amp', {watts: null}),
      device('b', 'Receiver', {watts: 70})), []);
    expect(socketRows(panels[0])[0].map(s => s.number)).toEqual([8,7,6,5,4,3,2,1]);
    expect(socketRows(panels[1])[0].map(s => s.number)).toEqual([1,3,5,7,9,11,13,15]);
    expect(socketRows(panels[2])[0]).toHaveLength(24);
    expect(loadSummary(panels[0])).toBe('AC 40 W known / 40 W');
    expect(warnings.join(' ')).toMatch(/no available outlet/);
  });
  it('uses named areas and ignores drivers and passive Ethernet protection', () => {
    const { panels } = planWiring(...rack(sw, device('p', 'WB-200-CE-4 Ethernet protection')), [
      endpoint('camera', null, 'Cam - Back Patio', 10), endpoint('driver', null, 'Google TV Driver', null)]);
    expect(panels[0].sockets.filter(s => s.sourceKey).map(s => s.label)).toEqual(['Camera – Back Patio']);
  });
  it('separates the dedicated faceplate jack and accessory AC from switch ports and controlled loads', () => {
    const [doc, specs] = rack(sw, wb, device('fp', 'WB-800-FP'), device('six', 'WB-800-IPVM-6'), device('fp2', 'WB-800-FP'));
    doc.devices[2].groupId = 'wb';
    doc.devices[4].groupId = 'six';
    const plan = planWiring(doc, specs, []);
    const [network, twelve, six] = plan.panels;
    expect(network.sockets.filter(s => s.sourceKey).map(s => s.sourceKey)).toEqual(['wb', 'six']);
    expect(twelve.sockets.filter(s => s.sourceKey).map(s => s.sourceKey)).toEqual(['sw']);
    expect(wiringLabels(plan).some(l => l.title.includes('Accessory AC') && l.lines[0].includes('U40'))).toBe(true);
    expect(six.sockets[5]).toMatchObject({ reserved: true, sourceKey: 'fp2' });
  });
  it('separates conference LAN clients from passive stands, HDMI transport and TV service boxes', () => {
    const [doc, specs] = rack(
      device('sw', 'AN-220-SW-R-16-POE'), wb, device('router', 'AN-220-RT'),
      device('core', 'Core Nano', { networkPorts: 2, category: 'networking' }),
      device('mx', 'AC-MX-42', { category: 'Switches & Matrixes' }),
      device('pc', 'Mini PC'), device('amp', 'PROA250.1'),
      device('ir', 'Global Caché IP2IR iTach TCP/IP to IR Converter'),
      device('click', 'Barco Commercial ClickShare C-10', { watts: null }),
      device('tvbox', 'Xfinity X1 TV Box'), device('ext', 'B-540-EXT-70-SLIM'),
    );
    const line = (key: string, model: string, name = model) => ({ ...endpoint(key, 'Meeting Room', name, null), model });
    const plan = planWiring(doc, specs, [
      line('stand', 'QSC-TSC-710T-G3', 'Table Top Stand for 7" and 10" Touchscreen Controller'),
      line('controller', 'TSC-70-G3', 'QSC 7" High Definition Touch Screen Controller'),
      line('mic', 'MXA710', 'Shure Linear Array Microphone - 4 ft'),
      line('camera', 'QSC-NC-110', 'QSC Fixed-Lens HD ePTZ Conference Camera'),
      line('small', 'WB-250-IPW-2', 'WattBox 250-Series (Wi-Fi or Wired)'),
      line('cord', 'WattBox IEC Power Cord'), line('frame', 'Deco TV Frames'),
      line('display', 'QN85LS03FAFXZA', 'Samsung The Frame Pro Smart TV'),
    ]);
    expect(plan.panels).toHaveLength(2);
    const [network, power] = plan.panels;
    const keys = (sockets: typeof network.sockets) => sockets.filter(s => s.sourceKey).map(s => s.sourceKey).sort();
    expect(keys(panelSockets(network))).toEqual(['amp','camera','click','controller','core','display','ir','mic','mx','pc','router','wb']);
    expect(keys(power.sockets)).toEqual(['amp','click','core','ext','ir','mx','pc','router','sw','tvbox']);
    expect(network.usedW).toBe(31.9);
    expect(network.sockets.slice(0, 3).map(s => s.watts)).toEqual([15.4, 10, 6.5]);
    expect(network.sockets.find(s => s.sourceKey === 'display')?.label).toBe('Samsung TV – Meeting Room');
    expect(power.sockets.find(s => s.sourceKey === 'click')?.watts).toBe(24);
    expect(plan.warnings.join(' ')).toMatch(/Mini PC.*Ethernet/);
    expect(plan.warnings.join(' ')).toMatch(/Xfinity X1 TV Box/);
    expect(plan.warnings.join(' ')).toMatch(/WattBox 250/);
  });
  it('keeps conference cameras off the NVR and distinguishes the PoE IR variant and touchscreen sizes', () => {
    const { panels } = planWiring(...rack(
      device('rec', 'LUM-221-NVR-8CH-4T'), sw, wb, device('ir', 'IP2IR-P'), device('ts', 'FG-901373-00'),
    ), [cam1, endpoint('conf', 'Meeting Room', 'QSC-NC-110', null)]);
    expect(panels[0].sockets.filter(s => s.sourceKey).map(s => s.sourceKey)).toEqual(['west']);
    expect(panels[1].sockets.find(s => s.sourceKey === 'ts')?.watts).toBe(30);
    expect(panels[1].sockets.find(s => s.sourceKey === 'conf')?.watts).toBe(6.5);
    expect(panels[1].sockets.find(s => s.sourceKey === 'ir')?.estimate).toBe(true);
    expect(panels[2].sockets.some(s => s.sourceKey === 'ir' || s.sourceKey === 'ts')).toBe(false);
  });
  it('fits even a full-length custom name on a cable sticker', async () => {
    const label = 'W'.repeat(120);
    const initial = planWiring(...rack(sw), [cam1]);
    const plan = editWiringLabel(initial, { deviceId: sw.id, number: 1, label })!;
    const pdf = await PDFDocument.create();
    const regular = await pdf.embedFont(StandardFonts.Helvetica);
    const [sticker] = wiringLabels(plan, regular);
    expect(sticker.lines.join('')).toBe(label);
    expect(sticker.lines.length).toBeLessThanOrEqual(5);
    expect(sticker.lines.every(s => regular.widthOfTextAtSize(s, 7) <= 175)).toBe(true);
  });

  it('paginates long schedules and tolerates non-WinAnsi room names in printed diagrams', async () => {
    const plan = planWiring(...rack(device('48', '48-port Switch'), wb), [{ ...tv, location: 'Café • ทางเข้า' }]);
    const pdf = await PDFDocument.create();
    const regular = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    drawWiring(pdf, plan, { regular, bold, header: () => 630, footer: () => {} });
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(3);
    expect((await pdf.save()).length).toBeGreaterThan(4000);
  });
});

it('patches the approved port once and reserves the planned uplink',()=>{
  const [doc,specs]=rack(sw)
  const sheet=planWiring(doc,specs,[
    {...endpoint('sw','Rack',sw.model),networkUplink:20,networkClients:[{number:9,sourceKey:'west',label:'Patio camera',watts:12.5}]},
    {...cam1,assignedNetwork:true}
  ])
  expect(sheet.panels[0].sockets[8]).toMatchObject({label:'Patio camera',watts:12.5})
  expect(sheet.panels[0].sockets[19].reserved).toBe(true)
  expect(sheet.panels[0].usedW).toBe(12.5)
})
