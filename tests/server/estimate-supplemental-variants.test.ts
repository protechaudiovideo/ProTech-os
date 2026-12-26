import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { compileDesign, designSkus, type Requirement } from '../../server/proposals/consultations/design';

const catalog = designSkus.map(
  (sku): DraftLine => ({
    key: '',
    productId: sku,
    sku,
    source: 'pricelist',
    model: sku,
    category: 'Equipment',
    name: sku,
    manufacturer: '',
    quantity: 1,
    room: '',
    system: '',
    note: '',
    priceCents: 100,
    costCents: 50,
    msrpCents: null,
    taxable: true,
    laborHoursPerUnit: 0.5,
    imageUrl: '',
  }),
);
const visit = [
  'Include an alarm system at the entry.',
  'The hardwired smoke detector stays in the upstairs hall.',
  'With our alarm we have a combination detector that senses smoke and heat.',
  'That one talks to our alarm panel.',
  'Putting this one in the upstairs hall leaves the existing ones alone.',
  'The two do different jobs.',
  'One downstairs in the foyer.',
  'Can you show those two and check the locations first?',
];
const retained: Requirement = {
  role: 'smoke',
  state: 'existing',
  room: 'Upstairs Hall',
  quantity: 1,
  model: '',
  cites: [2, 6],
};
const proposed: Requirement = {
  ...retained,
  state: 'include',
  cites: [3, 5, 7, 8],
  anchor: 'combination detector that senses smoke',
};
function estimate(sentences = visit, rows: Requirement[] = [retained, proposed]) {
  const plan: DraftPlan = {
    title: '',
    summary: '',
    scope: '',
    rooms: [],
    lines: [],
    assumptions: [],
    openQuestions: [],
    labor: [],
    finished: true,
    prewire: [],
  };
  const proof: { lineKey: string; quote: string }[] = [];
  compileDesign(
    plan,
    [{ ...proposed, role: 'alarm', room: 'Entry', cites: [1], anchor: 'alarm system' }, ...rows],
    catalog,
    sentences.join(' '),
    proof,
    [],
  );
  const devices = plan.lines.filter((l) => l.sku === 'QC-PROSIXCMBOV');
  return { plan, devices, quotes: devices.map((d) => proof.find((p) => p.lineKey === d.key)?.quote) };
}

it('does not promise a spare camera cable where only a declined camera was discussed', () => {
  const spare: Requirement = { ...retained, role: 'dataWire', room: 'Shed', cites: [2] };
  const excluded: Requirement = { ...spare, role: 'camera', state: 'exclude', cites: [3] };
  const sentences = [visit[0], 'We have existing camera wiring at the shed.', 'Skip the camera in the shed.'];
  expect(estimate(sentences, [spare, excluded]).plan.prewire).toEqual([]);
  expect(estimate(sentences, [spare, { ...excluded, room: 'Gate' }]).plan.prewire).toMatchObject([
    { room: 'Shed', endpoint: 'camera', status: 'reuse' },
  ]);
});

describe('a separate detector beside a retained wired one', () => {
  it.each([true, false])('preserves the request and hold with the panel sentence cited = %s', (cited) => {
    const request = cited ? { ...proposed, cites: [3, 4, 5, 7, 8] } : proposed;
    const { plan, devices, quotes } = estimate(visit, [
      retained,
      request,
      { ...request, room: 'Foyer', cites: [3, 7, 8] },
    ]);
    expect(devices.map((l) => [l.room, l.quantity])).toEqual([
      ['Upstairs Hall', 1],
      ['Foyer', 1],
    ]);
    expect(quotes).toEqual([visit[2], visit[2]]);
    expect(plan.finished).toBe(false);
    expect(plan.openQuestions.join(' ')).toContain(
      'Verify separate monitoring coverage and final placement in Upstairs Hall',
    );
    expect(plan.monitoringOffer).toBeUndefined();
  });

  it('uses only the immediately following statement about the cited detector', () => {
    const speech = [...visit];
    speech[3] = 'It reports to the alarm panel.';
    expect(estimate(speech).devices).toHaveLength(1);
    for (const intervening of ['A motion sensor goes here.', 'The price is private.']) {
      speech[3] = intervening + ' ' + visit[3];
      const row = intervening.includes('private') ? proposed : { ...proposed, cites: [3, 6, 8, 9] };
      expect(estimate(speech, [retained, row]).devices).toEqual([]);
    }
  });

  it.each([
    [2, 'We have a smoke detector at the other property.'],
    [2, 'I have a combination detector that senses smoke.'],
    [2, 'I bought a smoke detector.'],
    [2, 'Our homeowner-supplied smoke detector is here.'],
    [2, 'The owner supplies a smoke detector.'],
    [2, 'Reuse the existing smoke detector.'],
    [2, 'A smoke detector and a motion sensor go here.'],
    [3, 'That one might talk to our alarm panel.'],
    [3, 'That one talks to our alarm panel?'],
    [3, 'That one talks to our alarm panel at the other house.'],
    [3, 'That one does not talk to our alarm panel.'],
    [3, 'That one talks to our alarm panel but the owner supplies it.'],
    [3, 'The motion sensor talks to our alarm panel.'],
    [4, 'Putting this one in the garage leaves the existing ones alone.'],
    [5, 'They look alike.'],
    [7, 'We only discussed these.'],
    [7, 'Maybe show those two.'],
    [7, 'Please show those two only if we decide later.'],
    [7, 'Show the entry keypad.'],
    [7, 'We will not add a second one.'],
    [7, 'Show those two for the other site.'],
    [7, 'Show those two, but I will supply them.'],
    [7, 'Do not include those two.'],
    [7, 'Skip the smoke detector in the upstairs hall.'],
    [7, 'The owner will supply the additional detector in the upstairs hall.'],
  ] as const)('keeps the exception closed on sentence %i, %s', (i, text) => {
    const speech = [...visit];
    speech[i] = text;
    expect(estimate(speech).devices).toEqual([]);
  });

  it('cannot supply a missing count, override a hold or create an omitted requirement', () => {
    for (const state of ['others', 'exclude', 'optional', 'unknown'] as const) {
      expect(estimate(visit, [retained, proposed, { ...retained, state }]).devices).toEqual([]);
      expect(estimate(visit, [retained, proposed, { ...retained, room: 'Whole Home', state }]).devices).toEqual([]);
    }
    for (const quantity of [null, 2]) {
      expect(estimate(visit, [retained, { ...proposed, quantity }]).devices).toEqual([]);
    }
    expect(estimate(visit, [retained]).devices).toEqual([]);
    for (const change of ['Skip the smoke detector in the upstairs hall.', 'The homeowner will supply that one.']) {
      expect(estimate([...visit, change]).devices).toEqual([]);
    }
  });
});
