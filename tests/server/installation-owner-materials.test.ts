import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { ownerDataMaterials } from '../../server/proposals/consultations/installation-owner-materials';
import {
  addInstallationMaterials,
  ownerSuppliedDataCable,
} from '../../server/proposals/consultations/installation-materials';
import { sourceOutletParts } from '../../server/proposals/consultations/installation-outlets';

const route = 'Run four Cat6 lines to the office.';
const walk = [
  '[00:01] Owner: I bought two boxes of Cat6. My connectors and wall plates are in the closet.',
  '[00:02] Technician: ' + route + ' That brings us to four cables back at the rack.',
];
const offer =
  'Owner: I have the screws, labels, rings and straps. I’m supplying all the materials. Can you bill me just the installation labor?';
const reply = 'Technician: Yes. We’ll use your materials for the entire project. You’re doing the painting, right?';
const close = 'Owner: Yes, go ahead with those four.';
const script = [...walk, offer, reply, close].join('\n');
const line = (key: string, sku: string, name: string): DraftLine => ({
  key,
  sku,
  name,
  model: sku,
  manufacturer: 'Example',
  source: 'pricelist',
  category: 'Wiring',
  system: 'Wiring',
  room: 'Office',
  productId: sku,
  quantity: 1,
  priceCents: 12111,
  costCents: 2200,
  msrpCents: null,
  note: '',
  imageUrl: '',
  taxable: true,
  laborHoursPerUnit: 0.2,
});
const stock = [
  line('D1', 'NST-CAT6-1000-BLU', 'Cat 6 cable (1,000 ft)'),
  line('M2', '352-V2710/WH/25', 'Cat 6 jacks (25-pack)'),
  line('L3', 'Plate', 'Single wall plate'),
  line('M4', 'Parts & Materials', 'Installation Parts and Materials'),
  line('L5', 'Tie', 'Cable ties'),
  line('L6', 'Ring', 'Low-voltage ring'),
  line('L7', 'Lead', 'Patch cord'),
];
function run(transcript = script, count = 4, extra: DraftLine[] = []) {
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    rooms: ['Office'],
    lines: structuredClone([...stock, ...extra]),
    prewire: [
      {
        room: 'Office',
        endpoint: 'data',
        status: 'new',
        locations: 1,
        cablesPerLocation: count,
        path: '',
        evidence: route,
        access: 'open',
        cuts: false,
        transition: false,
      },
    ],
    labor: [],
    assumptions: [],
    finished: true,
    openQuestions: [
      'Design review · Measure 4 data runs and service loops. Verify cable rating and stock quantity before quoting.',
      'Confirm panel capacity.',
    ],
  };
  const proof = plan.lines.map((l) => ({ lineKey: l.key, quote: route }));
  const apply = () => {
    addInstallationMaterials(plan, stock, transcript, proof);
    sourceOutletParts(plan, transcript, []);
  };
  apply();
  return { plan, proof, apply };
}
describe('customer provides all data installation materials', () => {
  it.each([
    script,
    script
      .replace('I’m supplying all the materials', 'We will provide every bit of material')
      .replace('materials for the entire project', 'supplies for all of it'),
    script
      .replace('I’m supplying all the materials', 'We have all of the supplies')
      .replace('just the installation labor', 'labor only')
      .replace('your materials for the entire project', 'all your supplies'),
    script.replace('the entire project', 'all four runs'),
  ])('requires the installer acceptance as well as the customer offer (%#)', (text) => {
    expect(ownerSuppliedDataCable(text, 4)).toBe(true);
    expect(ownerSuppliedDataCable(text, 3)).toBe(false);
    const { plan, proof, apply } = run(text);
    expect(plan.lines).toEqual([]);
    expect(proof).toEqual([]);
    expect(plan.prewire?.[0].cablesPerLocation).toBe(4);
    expect(plan.labor).toEqual([]);
    expect(plan.pendingProducts).toBeUndefined();
    expect(plan.openQuestions).toContain('Confirm panel capacity.');
    expect(plan.openQuestions.join(' ')).toContain('compatibility');
    expect(plan.openQuestions.join(' ')).not.toContain('stock quantity');
    const initial = structuredClone(plan);
    apply();
    expect(plan).toEqual(initial);
  });

  it.each([
    script.replace(reply, ''),
    script.replace(reply, 'Owner: We’ll use your supplies.'),
    script.replace(reply, 'Electrician: We’ll use your supplies.'),
    script.replace(reply, 'Technician: Okay.'),
    script.replace(reply, 'Technician: No. We will use your supplies.'),
    script + '\nOwner: Actually, use yours.',
    script + '\nCustomer: We are out of jacks.',
    script.replace(reply, 'Technician: We will use your materials if they match.'),
    script.replace(reply, 'Technician: We’ll supply the jacks. We’ll use your supplies for all of it.'),
    script.replace(reply, 'Technician: We’ll use your supplies for the kitchen.'),
    script.replace(reply, 'Private: The agreement costs $100.\n' + reply),
    script.replace('all the materials', 'all the materials except the plates'),
    script.replace('all the materials', 'all the materials for the office'),
    script.replace('all the materials', 'all the materials if they arrive'),
    script.replace('all the materials', 'all the materials for $200'),
    script.replace('those four', 'those five'),
    script + '\nOwner: I changed my mind.',
    script + '\nOwner: Scratch that.',
    script + '\nOwner: Please supply a box of cable.',
    script + '\nPrivate: Bring your own cable for $60.',
    script + '\nTechnician: I’ll provide the patch cords.',
    script + '\nTechnician: We will use our cable.',
    script + '\nTechnician: Those plates are damaged.',
    script + '\nOwner: I can’t find the jacks.',
    script + '\nTechnician: We need more connectors.',
    script + '\nOwner: Use ours instead.',
    script + '\nTechnician: We’ll cut the wire from our stock.',
  ])('keeps ambiguous, conditional, revised or mixed supplies for review (%#)', (text) => {
    expect(ownerDataMaterials(text, 4)).toBe('review');
    expect(ownerSuppliedDataCable(text, 4)).toBe(false);
    const { plan } = run(text);
    expect(plan.lines).toEqual([]);
    expect(plan.openQuestions.join(' ')).toContain('before pricing materials');
    expect(plan.pendingProducts).toBeUndefined();
  });
  it.each([
    script.replace(offer, 'Owner: I have the wires and some of the materials. Just the labor?'),
    script.replace(offer, 'Owner: We are providing all the materials.'),
    script.replaceAll('Cat6', 'speaker'),
    script.replace(offer, 'Technician: We’ll supply all the materials. Labor only.'),
  ])('does not infer a project-wide agreement from different work or a partial claim (%#)', (text) => {
    expect(ownerDataMaterials(text)).toBeUndefined();
  });
  it('preserves existing manual rows, customer equipment and unrelated items', () => {
    const extra = [
      line('manual', 'manual', 'Data jacks'),
      { ...line('L9', 'supplied', 'Cable ties'), clientSupplied: true as const, priceCents: 0 },
      line('D10', 'equipment', 'Projector'),
    ];
    const { plan, proof } = run(script, 4, extra);
    expect(plan.lines).toEqual(extra);
    expect(proof.map((p) => p.lineKey)).toEqual(extra.map((l) => l.key));
  });
  it('keeps an unresolved count as a hold without modifying the pull list', () => {
    const { plan } = run(script, 2);
    expect(plan.lines).toEqual([]);
    expect(plan.openQuestions.join(' ')).toContain('before pricing materials');
    expect(plan.prewire?.[0].cablesPerLocation).toBe(2);
  });
});
