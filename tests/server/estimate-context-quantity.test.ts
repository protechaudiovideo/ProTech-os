import { expect, it } from 'vitest';
import { pairedOrder } from '../../server/proposals/consultations/equipment-selection';
import { contradictsPurchase } from '../../server/proposals/consultations/installation-ownership';
import type { DraftLine } from '@shared/schema/consultations';

const radio = {name:'Harbor Cloud 360 Radio', model:'Cloud 360'};
const offer = 'Technician: I can supply a pair of Cloud 360 radios for the Studio.';
const decision = 'Customer: Please do.';
const verify = (lines:string[], sources = lines) =>
  pairedOrder(radio,'Studio',sources,lines,lines.join('\n'),[]);

it('accepts an approved pair of matching radios, never an unrelated pair', () => {
  expect(verify([offer,decision])).toBe(true);
  expect(verify(['Order a pair of Cloud 360 radios for the Studio.'])).toBe(true);
  const both = 'Technician: Those were both Harbor Cloud 360 radios.';
  expect(verify([both,'Customer: Order both.'])).toBe(true);
  for (const lines of [
    [offer], [offer, 'Technician: Please do.'], [offer, 'Customer: Only if we have room.'],
    [offer, 'Technician: We can also order a dimmer.', decision],
    [offer.replace('360','370'), decision], [offer.replace('Studio','Garden'),decision],
    [offer.replace('Cloud 360 radios','radio stands'),decision],
    ['Power is needed for both ends.', 'Customer: Do both.'],
    [both,'Customer: Order both.','Customer: Wait, just one.'],
    ['Order a pair of Cloud 360 radios for the Studio pending approval.'],
  ]) expect(verify(lines),lines.join(' ')).toBe(false);
});

it('checks the parent and room before pricing one matching accessory per device', () => {
  const accessory = {name:'Echo Radio Cradle',model:'RC1'};
  const name = 'Echo Radio';
  const row = {room:'Studio', quantity:2, name} as DraftLine;
  const text = ['Supply one Echo radio cradle for each radio in the Studio.'];
  const request = ['The Echo radio cradle fits.', 'Bring one for each radio in the Studio.'];
  const check = (items: DraftLine[], speech = request) =>
    pairedOrder(accessory,'Studio',speech,speech,speech.join('\n'),items);
  expect(check([row])).toBe(true);
  for(const rows of [
    [], [row,row], [{...row, clientSupplied:true as const}], [{...row,room:'Library'}],
    [{...row,quantity:1}], [{...row,name:'Echo Pair of Radio'}], [{...row,name:'Echo Subwoofer'}],
  ]) expect(check(rows)).toBe(false);
  expect(check([] ,text)).toBe(false);
});

it('counts separate controls only against the named devices, not unrelated pairs or other rooms', () => {
  const part = {name:'Arbor Shade Controller',model:'S1'};
  const order = 'We will include one Arbor shade controller for each.';
  const check = (fact:string) => {
    const words = [fact,order];
    return pairedOrder(part,'Library',words,words,words.join('\n'),[]);
  };
  expect(check('Both shades stay in the Library.')).toBe(true);
  expect(check('Both windows open.')).toBe(false);
  expect(check('Both shades stay in the Cellar.')).toBe(false);
  expect(check('Both shades might come out.')).toBe(false);
});

it('treats missing dimming as a switch specification, without suppressing a refusal', () => {
  const light = {name:'Orbit On-Off Switch',manufacturer:'Orbit',model:'O1',sku:'O1',category:'Lighting'};
  expect(contradictsPurchase(light,['Supply the Orbit on-off switch, no dimming.'],'Hall')).toBe(false);
  expect(contradictsPurchase(light,['No Orbit on-off switch, no dimming.'],'Hall')).toBe(true);
  expect(contradictsPurchase({...light,name:'Orbit Dimming Switch'},['Supply the Orbit dimming switch, no dimming.'],'Hall')).toBe(true);
});
