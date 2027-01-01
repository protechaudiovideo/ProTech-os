import { expect, it } from 'vitest';
import { controlProfiles } from '../../shared/signal-control';
import { connect } from '../../shared/signal-wiring';
import type { SignalPlan, SignalUnit } from '../../shared/signal-types';

const profiles = (brand: string, model: string, sku = '') =>
  controlProfiles({ brand, model, sku, name: '', category: '' });
function unit(brand: string, model: string): SignalUnit {
  const [profile] = profiles(brand, model);
  return { ...profile, id: model, name: profile.label, sourceKey: model };
}

it.each([
  ['C4-CORE-LITE-TS-V-BL', 3, 1, 0, 0, 0],
  ['CORE 1', 4, 2, 0, 1, 0],
  ['CORE 3 Controller', 6, 3, 1, 1, 2],
  ['C4-CORE5', 8, 4, 4, 3, 3],
] as const)('maps the control and audio connections on %s', (model, ir, serial, relays, coax, analog) => {
  const { ports, source } = unit('Control4', model);
  expect(source).toContain('https://docs.control4.com/');
  expect(new Set(ports.map(p => p.id)).size).toBe(ports.length);
  for (const [kind, count] of Object.entries({ ir, serial, relay: relays, hdmi: 1, coax, analog })) {
    expect(ports.filter(p => p.kind === kind && p.direction === 'out')).toHaveLength(count);
  }
  expect(ports.filter(p => p.kind === 'contact' && p.direction === 'in')).toHaveLength(relays);
});

it('reserves the printed IR jack only when its corresponding serial mode is used', () => {
  const processor = unit('Control4', 'CORE 5');
  const nano = unit('Q-SYS', 'Core Nano');
  const emitters = unit('Control4', 'C4-CBLIRF-BULK');
  const plan: SignalPlan = { units: [processor, nano, emitters], links: [] };
  const serial = (n: number) => ({ terminal: { unit: processor.id, port: 'serial-' + n }, connect: { unit: nano.id, port: 'serial-1' } });
  const ir = (n: number) => ({ terminal: { unit: processor.id, port: 'ir-' + n }, connect: { unit: emitters.id, port: 'ir-1' } });
  const shared = connect(plan, serial(3))!;
  expect(connect(shared, ir(1))).toBeNull();
  expect(connect(shared, ir(2))?.links).toHaveLength(2);
  expect(connect(connect(plan, ir(1))!, serial(3))).toBeNull();
  expect(connect(connect(plan, ir(1))!, serial(1))?.links).toHaveLength(2);
});

it('allows CORE 3 audio and relay connections and blocks conflicting USB device interfaces', () => {
  const processor = unit('Control4', 'CORE 3');
  const mixer = unit('QSC', 'FG-901148-00');
  const nano = unit('QSC', 'Core Nano');
  const plan: SignalPlan = { units: [processor, mixer, nano], links: [] };
  const wire = (source: string, target: SignalUnit, dest: string) => ({
    terminal: { unit: processor.id, port: source }, connect: { unit: target.id, port: dest },
  });
  const relay = connect(plan, wire('relay-1', mixer, 'gpi-1'))!;
  expect(connect(relay, wire('analog-out-2', mixer, 'rca-in-4'))?.links).toHaveLength(2);
  const usb = connect(plan, wire('usb-1', nano, 'usb-b'))!;
  expect(connect(usb, { terminal: { unit: mixer.id, port: 'usb' }, connect: { unit: nano.id, port: 'usb-c-device' } })).toBeNull();
});

it('matches exact catalog aliases and keeps mount kits and unrelated models out', () => {
  expect(profiles('Control4', 'CORE 1', 'C4-CORE1-RMK')).toEqual([]);
  expect(profiles('Control4', 'C4-CORE3-WM')).toEqual([]);
  expect(profiles('Control4', 'CORE Lite', '')).toEqual(profiles('Control4', '', 'C4-CORE-LITE-V-BL'));
  expect(profiles('QSC', 'CORE 3')).toEqual([]);
  expect(unit('Global Caché', 'IP2IR iTach TCP/IP to IR Converter').ports.filter(p => p.kind === 'ir')).toHaveLength(3);
  expect(unit('QSC', 'FG-901494-00').ports.filter(p => p.kind === 'contact')).toHaveLength(8);
  expect(unit('QSC', 'QIO-ML2X2').ports).toHaveLength(4);
  expect(unit('QSC', 'Core 8 Flex').ports.filter(p => p.kind === 'balanced')).toHaveLength(8);
  expect(unit('QSC', 'Core 110f').ports.filter(p => p.face === 'front')).toHaveLength(2);
  expect(unit('QSC', 'Core 110f v2').ports.some(p => p.face === 'front' || p.kind === 'contact')).toBe(false);
  expect(unit('Crestron', 'CP4').ports.filter(p => p.kind === 'relay')).toHaveLength(8);
});

it('uses physical Zigbee IO pins for two relays or mixed contacts without double-booking', () => {
  const controller = unit('Control4', 'CORE 5');
  const io = unit('Control4', 'C4-Z2IO');
  const start: SignalPlan = { units: [controller, io], links: [] };
  const wire = (pin: string, other: string) => ({
    terminal: { unit: io.id, port: pin }, connect: { unit: controller.id, port: other },
  });
  const one = connect(start, wire('relay-1', 'contact-1'))!;
  expect(connect(one, wire('contact-1', 'relay-1'))).toBeNull();
  expect(connect(one, wire('contact-3', 'relay-1'))?.links).toHaveLength(2);
  const two = connect(one, wire('relay-2', 'contact-2'))!;
  expect(two.links).toHaveLength(2);
  expect(connect(two, wire('contact-4', 'relay-1'))).toBeNull();
  const c1 = connect(start, wire('contact-1', 'relay-1'))!;
  expect(connect(c1, wire('relay-2', 'contact-1'))).toBeNull();
});

it('keeps DMX and PWM connections distinct', () => {
  const gateway = unit('Creative Lighting', 'CRE-EDIDIO-10-1X');
  const decoder = unit('Control4', 'C4-DX-DEC-5');
  const tape = unit('Control4', 'C4-LP-RGBW-98');
  const start: SignalPlan = { units: [gateway, decoder, tape], links: [] };
  const incoming = { terminal: { unit: gateway.id, port: 'dmx-out' }, connect: { unit: decoder.id, port: 'dmx-in' } };
  const red = { unit: tape.id, port: 'pwm-red' };
  expect(connect(start, { ...incoming, connect: red })).toBeNull();
  expect(connect(connect(start, incoming)!, { terminal: { unit: decoder.id, port: 'pwm-1' }, connect: red })?.links).toHaveLength(2);
});

it('keeps saved mixer jack IDs while matching the input numbers printed on each rear panel', () => {
  const dsp = unit('Episode', 'Business Music Solution Digital Signal Processor - 8x4');
  expect(dsp.ports.filter(p => p.kind === 'analog' || p.kind === 'balanced')).toHaveLength(12);
  expect(dsp.ports.find(p => p.id === 'remote')).toMatchObject({ kind: 'contact', direction: 'in' });
  for (let i = 1; i <= 4; i++) {
    expect(dsp.ports.find(p => p.id === 'mic-in-' + i)).toMatchObject({ label: 'Mic/line in ' + (4 + i), direction: 'in' });
    expect(dsp.ports.find(p => p.id === 'rca-in-' + i)).toMatchObject({ label: 'RCA in ' + i, direction: 'in' });
  }
  const mixer = unit('QSC', 'MP-M80');
  expect(mixer.ports.find(p => p.id === 'rca-in-1')?.label).toBe('RCA in 9');
  expect(mixer.ports.find(p => p.id === 'rca-in-8')?.label).toBe('RCA in 16');
});
