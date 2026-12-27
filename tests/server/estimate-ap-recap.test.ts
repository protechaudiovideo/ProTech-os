import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { cleanTranscript, compileDesign, type Requirement } from '../../server/proposals/consultations/design';
import { reconcileRadioFloors } from '../../server/proposals/consultations/design-access-points';

const stock: DraftLine[] = ['AN-520-AP-I', 'AN-520-AP-O'].map(sku => ({
  key: '', source: 'pricelist', productId: sku, sku, model: sku, manufacturer: 'Araknis', name: 'Access point',
  quantity: 1, priceCents: 100, costCents: 50, msrpCents: null, category: 'Equipment', system: '', room: '',
  note: '', taxable: true, laborHoursPerUnit: 0.5, imageUrl: '',
}));
function item(room: string, quantity = 1, role: Requirement['role'] = 'ap'): Requirement {
  return { room, quantity, role, state: 'include', model: '', cites: [1, 2, 3] };
}
function price(rows: Requirement[], speech: string) {
  const plan: DraftPlan = {
    title: '', scope: '', summary: '', rooms: [], lines: [], assumptions: [], openQuestions: [],
    labor: [], finished: false, prewire: [],
  };
  compileDesign(plan, rows, stock, speech, [], []);
  return plan.lines.map(p => [p.room, p.sku, p.quantity]);
}
const split = [
  item('First Floor Lounge'), item('First Floor Den'), item('Second Floor', 2), item('Patio Roofline', 1, 'outdoorAP'),
];
const summary = 'Maybe we can put the outdoor AP over the deck. Araknis 520 access points. We counted four inside and one outside. Two on the first floor, two on the second floor.';
const walk = [
  item('Rack', 1, 'network'), item('Basement front'), item('Basement rear'), item('First Floor Office'),
  item('Second Floor'), { ...item('Second Floor standby'), state: 'optional' as const }, item('Third Floor'),
];
const speech = 'Install a new network. Put the access points on the existing cable runs. Two in the basement. One on this floor. One on the next floor. Bring another one in case we need one on the second floor. One on the third floor. Sounds good.';

describe('floor coverage agreed separately from exact AP mounting positions', () => {
  it('preserves a balanced order with the selected series without inventing destinations', () => {
    expect(price(split, summary)).toEqual([
      ['First Floor', 'AN-520-AP-I', 2], ['Second Floor', 'AN-520-AP-I', 2], ['Exterior', 'AN-520-AP-O', 1],
    ]);
  });

  it('counts a continuous walk between absolute levels without charging for the spare', () => {
    const base = speech.replace('existing cable runs', 'cable runs');
    expect(price(walk, base)).toEqual([
      ['Basement', 'AN-520-AP-I', 2], ['First Floor', 'AN-520-AP-I', 1],
      ['Second Floor', 'AN-520-AP-I', 1], ['Third Floor', 'AN-520-AP-I', 1],
    ]);
    expect(reconcileRadioFloors(walk, cleanTranscript(base), base)).toContain(walk[5]);
  });

  it.each([
    summary.replace('four inside', 'five inside'),
    summary.replace('Two on the first', 'Maybe two on the first'),
    summary.replace('first floor', 'third floor'),
    summary + ' The owner supplies the APs.',
    summary + ' I will buy the APs myself.',
    summary + ' Actually make that one on the first floor instead.',
    summary + ' Move the first floor APs to next year only.',
    summary + ' The owner will buy the outside one.',
    summary + ' Skip the outdoor access point.',
    summary + ' Do not install the one in the den.',
    summary + ' First Floor Lounge is prewire only.',
    summary + ' Skip the first floor AP for $400.',
    summary + ' Actually use a 320 indoor AP.',
  ])('keeps the original holds when the allocation is ambiguous or contradicted (%s)', text => {
    expect(reconcileRadioFloors(split, cleanTranscript(text), text)).toBe(split);
  });

  it('rejects repeated locations and separately excluded placements', () => {
    for (const rows of [
      [split[0], ...split.slice(0,1), ...split.slice(2)],
      [...split, { ...split[0], state: 'exclude' as const }],
      [...split, { ...split[3], state: 'others' as const }],
      [item('Garage'), ...split.slice(1)],
    ]) expect(reconcileRadioFloors(rows, cleanTranscript(summary), summary)).toBe(rows);
  });

  it.each([
    'One on the fifth floor. Sounds good.',
    'One on the third floor. Maybe.',
    'One on the third floor. Sounds good. Cancel all APs.',
    'One on the third floor. Sounds good. Only add those if needed.',
  ])('rejects unsupported floor sequences and conditional agreement (%s)', ending => {
    const text = speech.replace('existing cable runs', 'cable runs').replace('One on the third floor. Sounds good.', ending);
    expect(reconcileRadioFloors(walk, cleanTranscript(text), text)).toBe(walk);
  });
});

describe('confirmed exterior unit with the mounting area separate from the coverage area', () => {
  const outside = 'The outdoor access point will not reach all the way to the fountain.';
  const line = 'Install a wireless access point under the eaves.';
  const end = 'Araknis 520 access points. We counted two inside and one outside.';
  function order(instruction = line, last = end, range = outside, room = 'Patio') {
    const text = [range, 'We want wireless coverage for the patio.', instruction, last].join(' ');
    const total = cleanTranscript(text).findIndex(s=>s.includes('inside and')) + 1;
    return price([
      {...item('Study', 1),cites:[total-1,total]}, {...item('Workshop', 1),cites:[total-1,total]},
      {...item(room,1,'outdoorAP'),cites:[1,2,3,total],anchor:'outdoor access point'},
    ], text).filter(a=>a[1]==='AN-520-AP-O');
  }
  it.each([
    line, 'Put one access point on the roof.', 'At the pool, we will have one AP.',
    'By the deck, we are going to have a Wi-Fi access point there, and we will mount a light.',
  ])('quotes only an exterior position with an independently confirmed count (%s)', s => {
    expect(order(s)).toEqual([['Exterior','AN-520-AP-O',1]]);
  });
  it.each([
    'Put one AP on the shelf in the kitchen.', 'The roof is taller than the eaves.', 'We will supply one AP on the roof.',
    'Install an AP on the roof if necessary.', 'My outdoor AP is already on the roof.',
    'Put a camera on the roof and an access point in the workshop.', 'We discussed a roof antenna and an AP.',
    'Maybe we could mount one AP under the eaves.', 'Add two access points on the roof.',
    'Prewire one access point for the deck.', 'Install an AP inside overlooking the pool.',
    'Put an AP on the roof of the shed or the garage.', 'Put an AP in the kitchen and a camera on the roof.',
  ])('does not count an unconfirmed location (%s)', s => expect(order(s)).toEqual([]));
  it.each(['The owner supplies the outside one.', 'No, wait.', 'I will be buying that AP myself.',
    'My contractor provides the outside one.', 'Ours is already installed.', 'Wrong area, the point goes indoors.', 'Scratch that.', 'Do not put anything on the roof.',
    'Cancel the AP under the eaves.', 'Actually, the outside one is optional.', 'Only if it fits.',
    'We already own it.', 'Move the outside AP to phase two.', 'No work under the eaves.',
    'Drop the outdoor access point for $600.', 'We already have an outdoor AP at the pool.'])(
    'keeps withdrawals, conditions and client property out even with a matching total (%s)',
    s=>expect(order(line,end+' '+s)).toEqual([]));
  it.each([
    'If the walls are already open, put one AP on the roof.',
    'It might be best to put an AP on the roof.',
    'To cover the deck we could add a single access point inside.',
    'Probably install one access point under the eaves.',
    'Use the old pool conduit to put one AP in the kitchen.',
    'The pool is visible from here, so install one AP inside the bar.',
    'Put one AP by the office window overlooking the patio.',
    'A wireless source for the patio means we need to put an access point in the study.',
    'We will have an AP at the deck for you to install.',
    'Can we install a new AP on the deck?',
    'Put one AP under our eaves using my equipment.',
    'We plan to buy it ourselves, put one AP out on the roof.',
    'The electrician will mount one AP over the deck.',
    'Mount one AP outside eventually.',
    'Quote the labor to install one AP under the eaves.',
    'Please put one access point under the eaves as an option.',
    'The installer can mount a single access point under the eaves.',
  ])('distinguishes a directive from discussion, ownership or a service location (%s)',s=>expect(order(s)).toEqual([]));
  it.each(['Cancel the unit above the deck.', 'The customer wants to supply that AP.',
    'Leave out the AP for now.', 'Use an existing wireless access point under the eaves.',
    'The client can buy the outdoor access point.', 'Change the roof radio to a different brand.',
    'We decided not to do that.', 'That exterior work is prewire only.'])(
    'does not revive a superseded order earlier in the recording (%s)',s=>expect(order(line+' '+s,end)).toEqual([]));
  it('does not authorize an unsupported area, conflicting totals or a different model',()=>{
    expect(order(line,end,outside,'Nursery')).toEqual([]);
    expect(order(line,end.replace('one outside','two outside'))).toEqual([]);
    expect(order(line,end.replace('two inside','three inside'))).toEqual([]);
    expect(order(line,end,'The outdoor access point is already ours.')).toEqual([]);
    expect(order(line,end,'The outdoor access point is a UniFi U7 Outdoor.')).toEqual([]);
  });
});
