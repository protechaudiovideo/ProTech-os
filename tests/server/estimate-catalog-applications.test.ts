import {catalogPriorities} from '../../server/proposals/consultations/equipment-selection';
import {expect, it} from 'vitest';
import {rackRequest} from '../../server/proposals/consultations/room-evidence';
import {switchCapacity,localCoaxKit} from '../../server/proposals/consultations/design-capacity';

it('matches the requested floor size and holds ambiguous or unavailable wheel configurations', () => {
  for (const text of ['Order a fifteen you rolling rack', 'A fifteen U rolling rack', 'Add a 15U rack on casters'])
    expect(rackRequest(text,'')?.sku).toEqual('SR-FS-SYSTEM-DC-15U');
  for (const text of ['A rolling rack', 'Twelve U rolling rack','21U or 15U rolling rack','42U rolling rack','A 15U Middle Atlantic rolling rack'])
    expect(rackRequest(text,'')).toBeNull();
});
it('does not substitute an open frame for a requested locking door', () => {
  expect(rackRequest('Include a rack with a lock on the front','')?.sku).toBe('SR-WMS-12U');
  expect(rackRequest('Supply a 6U lockable rack','')).toBeNull();
  expect(rackRequest('A lockable rack','0E-WMR8RMS')).toBeNull();
  expect(rackRequest('A wall rack near the door lock','')?.sku).toBe('');
});
it('keeps local coax power separate from switch draw and reserves LAN capacity', () => {
  const kit={manufacturer:'Kiwee',sku:'KB-M3-03',name:'Kiwee MoCA PoE+ adapter',quantity:2};
  expect(localCoaxKit({...kit,model:'KB-M3-01'})).toBe(false);
  expect(localCoaxKit({...kit,manufacturer:'Other'})).toBe(false);
  const ap={sku:'AN-520-AP-I',quantity:2};
  const base=switchCapacity([ap]);
  const checked=switchCapacity([ap,kit]);
  expect(checked.ports).toBe(base.ports+2);
  expect(checked.poeWatts).toBe(base.poeWatts);
  expect(checked.sku).toBeTruthy();
  expect(switchCapacity([ap,{...kit,manufacturer:'Unknown'}]).sku).toBeNull();
});

import {decidedSources} from '../../server/proposals/consultations/equipment-selection';
it('keeps a final affirmative purchase distinct from an earlier maybe without clearing later reservations', () => {
  const item = {name:'4K laser projector',sku:'abc'};
  const decision='We need a ceiling mount and a 4K projector.';
  const earlier='Maybe we should get a projector.';
  const check = (lines:string[]) => decidedSources(item,lines,lines,/\b(?:maybe|optional)\b/i);
  expect(check([earlier,decision])).toEqual([decision]);
  for (const rows of [[decision,earlier],['Optional projector.',decision],[earlier,'We need a projector if they agree.'],
    ['Maybe use the existing projector.',decision],[earlier,'We need a projector mount.']])
    expect(check(rows)).toEqual(rows);
});

it('retrieves column speakers and outdoor bars for their applications without promoting brackets or ordinary bars', () => {
  const rank = catalogPriorities('Outdoor soundbar for the patio. Line array for a hall.');
  expect(rank('The Terrace Outdoor Soundbar')).toBeGreaterThan(0);
  expect(rank('Two-Way Column Speaker')).toBeGreaterThan(0);
  expect(rank('Two-Way Column Speaker Cover')).toBe(0);
  expect(rank('Outdoor Soundbar Bracket')).toBe(0);
  expect(rank('Indoor Soundbar')).toBe(0);
  expect(catalogPriorities('Generic TV')('Outdoor Soundbar')).toBe(0);
});

it('recognizes a projector by its actual catalog group even if the name is just a series and model', () => {
  const earlier = 'Maybe a projector would be nice.';
  const order = 'We need a projector and a ceiling mount.';
  const lines = [earlier,order];
  const item = {name:'Cinema X123', sku:'X123', category:'Display Devices > Projectors'};
  const read = (p:typeof item) => decidedSources(p,lines,lines,/\bmaybe\b/i);
  expect(read(item)).toEqual([order]);
  for (const suffix of ['Driver','Lens','Lamp','Mount','Screen','Cable','Kit']) {
    expect(read({...item,name:'Cinema X123 '+suffix})).toEqual(lines);
  }
  expect(read({...item,category:'Mounts > Projector Mounts'})).toEqual(lines);
});
