import { describe, it, expect } from 'vitest';
import type { DraftPlan, DraftLine } from '@shared/schema/consultations';
import { compileDesign, designSkus, type Requirement } from '../../server/proposals/consultations/design';

const product = (sku: string): DraftLine => ({
  key: '',
  source: 'pricelist',
  productId: sku,
  sku,
  model: sku,
  manufacturer: 'Sample',
  name: sku,
  quantity: 1,
  priceCents: 100,
  costCents: 50,
  msrpCents: null,
  category: 'Equipment',
  system: '',
  room: '',
  note: '',
  taxable: true,
  laborHoursPerUnit: 0.5,
  imageUrl: '',
});
const inventory = designSkus.map(product);
function requirement(
  role: Requirement['role'],
  i: number,
  quantity = 1,
  room = 'Office',
  state: Requirement['state'] = 'include',
): Requirement {
  return { role, cites: [i], quantity, room, state, model: '' };
}
function build(text: string, rows: Requirement[], catalog = inventory, initial: DraftLine[] = []) {
  const plan: DraftPlan = {
    title: '',
    scope: '',
    summary: '',
    rooms: [],
    lines: initial,
    assumptions: [],
    openQuestions: [],
    labor: [],
    finished: false,
    prewire: [],
  };
  const proof: { lineKey: string; quote: string }[] = [];
  const options: string[] = [];
  compileDesign(plan, rows, catalog, text, proof, options);
  return {
    plan,
    proof,
    options,
    parts: plan.lines.map((l) => l.sku),
    qty: (sku: string) => plan.lines.filter((l) => l.sku === sku).reduce((n, l) => n + l.quantity, 0),
  };
}

describe('spoken scope and equipment decisions', () => {
  it('prices the chosen panel family after a rejected platform, including a wireless control and contacts', () => {
    const speech = "We discussed Ring. We're not going to do Ring. We're going to do Honeywell. We'll do a Honeywell Pro A7. Add a wireless panel in the bedroom. Install three door window sensors. Add three glass breaks.";
    const rows = [
      { ...requirement('alarm',4), cites:[1,2,3,4] },
      requirement('keypad',5,1,'Bedroom'),
      requirement('contact',6,3),
      requirement('glass',7,3),
    ];
    const result = build(speech,rows);
    expect(result.parts).toEqual(expect.arrayContaining(['QC-PROA7PLUS-FA','QC-PROWLTOUCH']));
    expect(result.qty('QC-PROSIXCTV')).toBe(3);
    expect(result.qty('QC-PROSIXGB')).toBe(3);
    expect(build(speech + ' Actually keep Ring.',rows).parts).not.toContain('QC-PROA7PLUS-FA');
    expect(build(speech.replace("We're not going to do Ring.","We're considering Ring."),rows).parts).not.toContain('QC-PROA7PLUS-FA');
  });

  it('accepts a secondary location on a replacement touchscreen alarm order', () => {
    const speech = 'Getting your alarm system replaced with a new touchscreen for both here and upstairs.';
    expect(build(speech,[requirement('alarm',1),requirement('keypad',1,1,'Upstairs')]).parts)
      .toEqual(expect.arrayContaining(['QC-PROA7PLUS-FA','QC-PROWLTOUCH']));
  });

  it('separates gateway recording from a second recorder and keeps ordered storage', () => {
    const speech = 'We need to purchase a UniFi Dream Machine Beast. It will record the existing cameras. Add a 16 terabyte hard drive for the cameras.';
    const rows = [requirement('router',1),{...requirement('recorder',2),cites:[1,2]},requirement('drive',3)];
    const result = build(speech,rows);
    expect(result.parts).toContain('UDM-Beast');
    expect(result.parts).not.toContain('UNVR');
    expect(result.parts).toContain('UACC-HDD-E-16TB');
    expect(build(speech.replace('UniFi Dream Machine Beast', 'UDM Beast'),rows).parts).toContain('UDM-Beast');
    expect(build(speech.replace('16 terabyte','16 or 24 terabyte'),rows).parts).not.toContain('UACC-HDD-E-24TB');
    expect(build(speech+' Do not buy the drive.',rows).parts).not.toContain('UACC-HDD-E-16TB');
    expect(build(speech.replace('Beast','Pro Max'), rows).parts).toContain('UDM-Pro-Max');
    expect(build(speech.replace('Beast','Pro or Dream Machine Beast'), rows).parts).not.toContain('UDM-Pro');
  });

  it('applies a counted indoor and outdoor model recap to the correct rooms', () => {
    const speech = 'A structured network versus a mesh. Arachnus 520 APs in the house. We counted three inside and one outside. Two in the studio and one in the hall. One on the porch. Install a twenty-four port PoE switch and a new router.';
    const rows = [
      {...requirement('ap',2,2,'Studio'),cites:[1,2,3,4]},
      {...requirement('ap',2,1,'Hall'),cites:[2,3,4]},
      {...requirement('outdoorAP',2,1,'Porch'),cites:[2,3,5]},
      requirement('switch',6),requirement('router',6),
    ];
    const result = build(speech,rows);
    expect(result.qty('AN-520-AP-I')).toBe(3);
    expect(result.qty('AN-520-AP-O')).toBe(1);
    expect(result.parts).toEqual(expect.arrayContaining(['AN-220-RT','AN-220-SW-R-24-POE']));
    const fabricated = rows.map(r => r.room === 'Studio' ? { ...r, room: 'Storage shed' } : r);
    expect(build(speech, fabricated).qty('AN-520-AP-I')).toBeLessThan(3);
    expect(build(speech.replace('three inside', 'four inside'), rows).qty('AN-520-AP-I')).toBe(0);
    expect(build(speech+' Keep the existing mesh.',rows).qty('AN-520-AP-I')).toBe(0);
  });

  it('distinguishes a managed power strip outlet count from the adjacent switch', () => {
    const speech = 'Supply an Arachnos two hundred and twenty, a sixteen port PoE switch with a six port six watt box.';
    expect(build(speech,[requirement('switch',1)]).parts).toContain('AN-220-SW-R-16-POE');
  });
});

it('recommends residential pairs for a confirmed music list and holds specialty or reused speakers', () => {
  const rooms = ['Kitchen','Dining Room'];
  const order = 'Two speakers in the kitchen, two speakers in the dining room.';
  const rows = rooms.map(room => requirement('ceilingSpeaker',1,2,room));
  const result = build(order,rows);
  expect(result.qty('D85')).toBe(4);
  expect(result.plan.openQuestions.join(' ')).toContain('clearance and finish');
  expect(build('Two speakers in the kitchen.',rows.slice(0,1)).qty('D85')).toBe(0);
  for (const lead of ['Use existing ', 'Prewire only for ', 'Maybe ', 'Use invisible '])
    expect(build(lead+order,rows).qty('D85')).toBe(0);
});

it('distinguishes an explicitly ordered gateway from where the existing drive is installed', () => {
  const item={ ...requirement('router',1),cites:[1,2] };
  const order="Let's use the Dream Machine Beast.";
  expect(build(order+" The disk is connected to the UDM Pro.",[item]).parts).toContain('UDM-Beast');
  expect(build(order+" Keep the existing UDM Pro instead.",[item]).parts).not.toContain('UDM-Beast');
});
