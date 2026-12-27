import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { estimateLabor, prepareCatalogLabor } from '../../server/proposals/consultations/estimate-labor';
import { freezeDeviceMinutes } from '../../server/proposals/consultations/programming';
import { calculateQuote } from '@shared/proposals/calc';
import { linesFromPlan } from '../../server/proposals/consultations/materialize';
import { installationScope } from '../../server/proposals/consultations/installation-scope';

const tv = (room = 'Den', props: Partial<DraftLine> = {}): DraftLine => ({
  name: 'Samsung 65-inch TV', sku: 'QN65S90FAFXZA', manufacturer: 'Samsung', model: '', system: 'AV', category: '',
  key: room, room, note: '', source: 'pricelist', productId: room, quantity: 1, imageUrl: '', taxable: true,
  costCents: 75000, priceCents: 120000, msrpCents: null, laborHoursPerUnit: 0.83, ...props,
});
function price(text: string, lines = [tv()], labor: DraftPlan['labor'] = []) {
  const plan: DraftPlan = {
    title: '', summary: '', scope: '', rooms: [], lines, labor, assumptions: [], openQuestions: [], finished: true,
  };
  prepareCatalogLabor(plan, text);
  const tasks = estimateLabor(plan, { matches: [], notes: [], adjustments: [], eligible: 0, accessories: [] }, text);
  const shared = freezeDeviceMinutes(plan);
  installationScope(plan, text, tasks);
  const minutes = lines.map(l => [l.deviceLabor?.installMinutes, l.deviceLabor?.programmingMinutes]);
  const { laborCents } = calculateQuote({
    lines: linesFromPlan(plan), laborRateCents: 29500, laborCostCents: 0, taxBps: 0, laborTaxBps: 0,
    discountBps: 0, adjustments: [],
  });
  return { plan, shared, minutes, laborCents };
}

it.each([
  'Delivery only.', 'Please include delivery only.', 'Drop-off only.', 'No labor needed.', 'No installation required.',
  'No labor for the Samsung TV.', 'The television is delivery only.', 'Installation by the homeowner.',
  'Please do not include installation.', 'Leave it boxed.',
])('retains the purchase without labor for “%s”', restriction => {
  const { plan, minutes, laborCents } = price('Supply a new TV for the den. ' + restriction);
  expect(minutes).toEqual([[0, 0]]);
  expect(laborCents).toBe(0);
  expect(plan.lines[0]).toMatchObject({ priceCents: 120000, quantity: 1 });
  expect(plan.scope).toContain('without installation or programming');
});

it.each([
  'Is it delivery only?', 'It is not delivery only.', 'Maybe delivery only.', 'If delivery only, what will it cost?',
  'Install only the TV.', 'No labor rate increase.', 'The rooftop TV is delivery only.', 'The den piano is delivery only.',
  'The den projector is delivery only.', 'Wiring by others.', 'The dining room has no programming.',
  'Programming by others?', 'The den lights need no programming.', 'No programming needed for the garage TV.',
  'Delivery only. Actually, install it.', 'No programming. Program it after all.',
])('protects installation and programming from “%s”', text => {
  expect(price(text).minutes).toEqual([[30, 20]]);
});

it('honors a room-specific change without discarding another room or separate requested work', () => {
  const work = [{ key: 'survey', description: 'Site survey', room: 'Office', note: '', hours: 1 }];
  const { plan, minutes } = price('Delivery only. Actually, install the Office TV.', [tv(), tv('Office')], work);
  expect(minutes).toEqual([[0, 0], [30, 20]]);
  expect(plan.labor).toEqual(work);
  expect(plan.scope).toContain('equipment listed for the Den');
  expect(plan.scope).toContain('Office');
});

it('keeps adjacent item instructions in the correct room', () => {
  const text = 'Install the den TV. Supply one new office TV. Please include delivery only.';
  expect(price(text, [tv(), tv('Office')]).minutes).toEqual([[30, 20], [0, 0]]);
});

it.each(['Programming by others.', 'No programming needed.', 'Installation only.'])(
  'uses only the catalog install component for “%s”', text => {
    const { plan, minutes, laborCents } = price('Install a controller. ' + text, [tv('Office', {
      manufacturer: 'Control4', name: 'System Controller', sku: 'C4-CORE3',
      deviceLabor: { installMinutes: 45, programmingMinutes: 95 },
    })]);
    expect(minutes).toEqual([[45, 0]]);
    expect(laborCents).toBe(22125);
    expect(plan.lines[0].laborHoursPerUnit).toBe(0.75);
    expect(plan.scope).toContain('install a controller without programming');
    expect(plan.scope).not.toContain('program the controller');
  },
);

it('retains setup in a different location and protects the explicit split from shared setup', () => {
  const ap = (room: string) => tv(room, { name: 'Access Point', manufacturer: 'Araknis Networks', sku: 'AN-520-AP-I',
    deviceLabor: { installMinutes: 30, programmingMinutes: 0 } });
  const text = 'Install the access points on existing wiring. Programming by others in the Den.';
  const den = price(text, [ap('Den')]);
  expect(den.shared).toBe(0);
  expect(den.laborCents).toBe(14750);
  expect(price(text, [ap('Den'), ap('Office')]).shared).toBe(15);
  expect(price('Install a new TV. Programming by others.').minutes).toEqual([[30, 0]]);
  expect(price('No programming in the Den.', [tv(), tv('Office')]).minutes).toEqual([[30, 0], [30, 20]]);
});
