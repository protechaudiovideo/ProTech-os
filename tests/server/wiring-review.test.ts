import { expect, it } from 'vitest';
import type { WiringPlan } from '@shared/rack-wiring';
import type { SignalUnit, SignalPlan } from '@shared/signal-types';
import { videoProfiles } from '@shared/signal-video';
import { soundProfiles } from '@shared/signal-sound';
import { sourceProfiles } from '@shared/signal-source';
import { connect } from '@shared/signal-wiring';
import { wiringReview } from '@shared/wiring-review';

function units(sourceKey: string, brand: string, model: string, location = 'Living room'): SignalUnit[] {
  const item = { brand, model, name: model, sku: model, category: '' };
  return [videoProfiles, soundProfiles, sourceProfiles].flatMap(match => match(item)).map(profile =>
    ({ ...profile, id: sourceKey + (profile.part || ''), sourceKey, name: profile.label, location }));
}
const review = (units: SignalUnit[], links: SignalPlan['links'] = [], panels: WiringPlan['panels'] = []) =>
  wiringReview({ signals: { units, links }, panels, warnings: [] });
const kit = (key: string) => units(key, 'Binary', 'B-540-EXT-70-SLIM');

it('pairs only the two documented halves of each kit and makes no changes until accepted', () => {
  const equipment = [...kit('up'), ...kit('down'), ...units('audio', 'AVPro Edge', 'AC-AEX-KIT')];
  const snapshot = structuredClone(equipment);
  const { suggestions } = review(equipment);
  expect(suggestions.map(s => [s.terminal.unit, s.connect.unit])).toEqual([
    ['uptx', 'uprx'], ['downtx', 'downrx'], ['audiotx', 'audiorx'],
  ]);
  expect(equipment).toEqual(snapshot);
  const saved = connect({ units: equipment, links: [] }, suggestions[0])!;
  expect(saved.links).toHaveLength(1);
  expect(review(equipment, saved.links).suggestions).toEqual(suggestions.slice(1));
  // An existing cross-pair must never be replaced from this review.
  const crossPair = connect({ units: equipment, links: [] }, { terminal: suggestions[0].terminal, connect: suggestions[1].connect })!;
  expect(review(equipment, crossPair.links).suggestions).toEqual([suggestions[2]]);
});

it('does not infer a route from matching cable shapes, free matrix positions or ports in another rack', () => {
  const [tx, rx] = kit('a');
  const missing = review([tx, kit('b')[1]]);
  expect(missing.suggestions).toHaveLength(0);
  expect(missing.groups.find(g => g.kind === 'dependency')?.items).toHaveLength(2);
  expect(review([tx, { ...rx, peer: { id: 'b', name: 'Garage', locked: true } }]).suggestions).toEqual([]);
  expect(review([tx, { ...rx, source: undefined }]).suggestions).toEqual([]);
  const matrix = units('m', 'OREI', 'UHD44-EXB400R-K');
  const links = [1, 2, 3].map(i => ({ from: { unit: 'mtx', port: 'cat-out-' + i }, to: { unit: 'mrx' + i, port: 'cat-in-1' } }));
  expect(review(matrix, links).suggestions).toEqual([]);
  expect(review(matrix.slice(0, -1)).groups[0].kind).toBe('dependency');
});

it('offers a single documented audio return in one room, never an arbitrary HDMI input or stereo side', () => {
  const [bar] = units('bar', 'Sonos', 'Arc Ultra', ' Living Room ');
  const [tv] = units('tv', 'LG', 'OLED65C4PUA');
  expect(review([bar, tv]).suggestions).toMatchObject([
    { terminal: { unit: 'bar', port: 'arc' }, connect: { unit: 'tv', port: 'hdmi-in-2' } },
  ]);
  expect(review([bar, { ...tv, location: 'Bedroom' }]).suggestions).toEqual([]);
  expect(review([bar, { ...tv, ports: tv.ports.map(p => ({ ...p, manual: true })) }]).suggestions).toEqual([]);
  expect(review([bar, tv, ...units('second', 'LG', 'OLED65C4PUA')]).suggestions).toEqual([]);
  expect(review([bar, tv, ...units('sonos', 'Sonos', 'Amp')]).suggestions).toEqual([]);
  expect(review([bar, tv], [{ from:{ unit:'other', port:'hdmi' }, to:{ unit:'tv', port:'hdmi-in-2' } }]).suggestions).toEqual([]);
  const player = units('player', 'Apple', 'A1842');
  expect(review([...player, tv]).suggestions).toEqual([]);
  const unmarked = units('samsung', 'Samsung', 'QN85LS03FWFXZA');
  expect(review([bar, tv, ...unmarked]).suggestions).toEqual([]);
  const needs = review([bar, ...unmarked]);
  expect(needs.suggestions).toEqual([]);
  expect(needs.groups[0].items[0].reason).toContain('ARC');
});

it('separates software, panel assignments and missing evidence even for a powered TV', () => {
  const unknown = (id: string, label: string) => ({ id, sourceKey:id, label, name:label, ports:[], review:true });
  const list = [unknown('control','Control4 Driver'),unknown('network','24-port switch'),unknown('screen','Samsung TV'),
    ...units('music','Autonomic','AU-AMB-1'),...units('ip','Just Add Power','MC-TX1')];
  const { groups } = review(list, [], [{
    kind:'network',name:'Switch',deviceId:'rack1',sourceKey:'network',layout:'linear',usedW:0,budgetW:null,
    sockets:[{number:1,sourceKey:'screen',label:'Samsung TV'}],
  }]);
  const bucket = (kind: string) => groups.find(g => g.kind === kind)?.items.map(i => i.unit);
  expect(bucket('dependency')).toEqual(['ip']);
  expect(bucket('passive')).toEqual(['control']);
  expect(bucket('service')).toEqual(['network','music']);
  expect(bucket('verify')).toEqual(['screen']);
  expect(wiringReview({ panels:[], warnings:[] })).toEqual({ suggestions:[], groups:[] });
});

it('reports a missing amplifier while leaving speaker assignments to the field plan', () => {
  const speaker: SignalUnit = {
    id: 'room', name: 'Ceiling speaker – Office', label: 'Ceiling speaker', sourceKey: 'room', review: true,
    ports: [{ id: 'in', direction: 'in', kind: 'speaker', label: 'Speaker input' }],
  };
  expect(review([speaker]).groups[0].items[0].reason).toContain('amplifier');
  const ready = review([speaker, ...units('amp', 'Sonos', 'Amp Multi')]);
  expect(ready.groups.map(g => g.kind)).toEqual(['verify', 'mapped']);
  expect(ready.suggestions).toEqual([]);
});
