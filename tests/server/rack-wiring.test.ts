import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import type { RackDoc, DeviceSpec } from '@shared/rackbuilder-rules';
import { loadSummary, planWiring, socketRows, swapWiring, type RackEndpoint } from '@shared/rack-wiring';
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
  it('uses the physical socket order, distinguishes identical units by room and keeps field devices off rack AC', () => {
    const [doc, specs] = rack(sw, wb, device('r', 'AN-220-RT'), device('a', 'Apple TV'), device('v', 'SR-VENT-1U'),
      device('s', 'Strong Shelf'), device('b', 'ProTech branded panel'), device('u', 'UPS'));
    const { panels } = planWiring(doc, specs, [cam1, tv, cam2, endpoint('m', 'Home', 'TV mount', null),
      endpoint('w', 'Home', 'Wireless Camera', null), endpoint('a', 'Theater', 'Apple TV', null)]);
    const [network, power] = panels;
    expect(network).toMatchObject({ face: 'Rear', usedW: 16, sfp: 2, budgetW: 190 });
    expect(network.sockets.map(s => s.label)).toEqual(expect.arrayContaining(['Camera – West Side', 'Camera – Driveway', 'Samsung TV – Living Room', 'Apple TV – Theater']));
    expect(network.sockets.filter(s => s.sourceKey).map(s => s.sourceKey).sort()).toEqual(['a', 'east', 'r', 'tv', 'wb', 'west']);
    expect(network.sockets[23]).toMatchObject({ reserved: true, sourceKey: 'r' });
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
