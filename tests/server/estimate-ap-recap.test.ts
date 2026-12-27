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
