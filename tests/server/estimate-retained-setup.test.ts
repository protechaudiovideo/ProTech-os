import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { addClientInstallations } from '../../server/proposals/consultations/installation-ownership';
import { estimate } from '../../server/proposals/consultations/estimate';
import { setProposalsContext } from '../../server/proposals';
import { os } from '../../server/proposals/os/context';
import { db, resetDb } from './helpers';

const beam: DraftLine = {
  key: 'bar', productId: 'bar', source: 'pricelist', manufacturer: 'Sonos', model: 'Beam',
  sku: 'SONOS-BEAM2-BL', name: 'Sonos Beam', category: 'Speakers > Soundbars: Active',
  quantity: 1, priceCents: 49900, costCents: 32000, msrpCents: null, taxable: true,
  laborHoursPerUnit: 0.75, room: 'Studio', system: 'Audio', note: '', imageUrl: '',
};
const player = {
  ...beam, key: 'box', productId: 'box', manufacturer: 'Roku', model: 'Ultra',
  name: 'Roku Ultra Streaming Player', sku: 'ROKU-ULTRA-3', category: 'A/V Sources > Media Players & Servers',
  laborHoursPerUnit: 0.83, system: 'Video',
};
const arc = { ...beam, model: 'Arc Ultra - Black', name: 'Sonos Arc Ultra (Black)', sku: 'SONOS-ARC-2-BL' };
const prepare = (turns: string[], part = beam, cites = [1], count = 1, initial: DraftLine[] = []) => {
  const plan: DraftPlan = {
    title: '', scope: '', summary: '', assumptions: [], lines: initial, rooms: [], labor: [],
    openQuestions: [], finished: true,
  };
  const evidence: { lineKey: string; quote: string }[] = [];
  const item = { productId: part.productId!, room: 'Studio', quantity: count, cites };
  addClientInstallations(plan, [item, item], [part], turns, evidence);
  return { plan, evidence };
};

it('keeps a client unit separate from its independently purchased bracket and counts setup only once', () => {
  const bracket = { ...beam, productId: 'mount', key: 'mount', manufacturer: 'Sanus', sku: 'WSSBM', name: 'Sanus Mount for Sonos Beam' };
  const install = 'We already own a Sonos Beam and we need you to install my Beam in the studio.';
  const { plan, evidence } = prepare([install, 'Buy a new bracket for the Sonos Beam.'], beam, [1], 1, [bracket]);
  expect(plan.lines).toMatchObject([
    bracket,
    { quantity: 1, productId: beam.productId, clientSupplied: true, priceCents: 0, costCents: 0,
      taxable: false, laborHoursPerUnit: beam.laborHoursPerUnit },
  ]);
  expect(evidence).toEqual([{ lineKey: plan.lines[1].key, quote: install }]);
  expect(plan.openQuestions).toEqual([]);
  expect(beam.priceCents).toBe(49900);
});

it('accepts another exact alphabetic model and finish across consecutive ownership and setup turns', () => {
  const device = { ...beam, manufacturer: 'Northwind', model: 'Vista Max | White', name: 'Northwind Vista Max (White)', sku: 'V-MX-W' };
  const turns = ['We purchased one white Northwind Vista Max.', 'Please set it up in the studio.'];
  expect(prepare(turns, device, [1, 2]).plan.lines).toMatchObject([{ name: device.name, clientSupplied: true }]);
  expect(prepare(['I own a white Northwind Vista Max and I want you to set it up in the studio.'], device).plan.lines).toHaveLength(1);
  expect(prepare(turns, device, [1, 2]).evidence[0].quote).toBe(turns[0]);
  expect(prepare([turns[0].replace('Max.', 'Max and a speaker.'), turns[1]], device, [1, 2]).plan.lines).toEqual([]);
  expect(prepare(turns, device, [1]).plan.lines).toEqual([]);
  expect(prepare(turns, device, [2]).plan.lines).toEqual([]);
  expect(prepare([turns[0], 'The new TV arrived.', turns[1]], device, [1, 3]).plan.lines).toEqual([]);
});

it('does not infer a different tier, accessory, finish, count, work approval or destination', () => {
  const cases: [DraftLine, string][] = [
    [beam, 'Please install my Sonos Beam Ultra in the studio.'],
    [beam, 'Please install my Sonos Beam+ in the studio.'],
    [beam, 'We already own a Sonos Beam mount and want you to install my Beam mount in the studio.'],
    [beam, 'I have a Sonos Beam and I want you to install my TV in the studio.'],
    [beam, 'I have a Sonos Beam and I will install it in the studio.'],
    [beam, 'I own a Sonos Beam and install my Beam in the studio.'],
    [beam, 'I own a Sonos Beam and I want you to install my Beam in the kitchen.'],
    [beam, 'We own a Sonos Beam in the studio.'],
    [beam, 'Maybe install my Sonos Beam in the studio.'],
    [beam, 'Would you install my Sonos Beam in the studio?'],
    [beam, 'Please install my Sonos Beam in the studio if it fits.'],
    [beam, 'I bought two Sonos Beam speakers and I want you to install my Beam in the studio.'],
    [arc, 'I have a Sonos Arc Ultra and I need you to install my Arc Ultra in the studio.'],
    [arc, 'Please set up my white Sonos Arc Ultra in the studio.'],
    [arc, 'Please set up my black Sonos Arc in the studio.'],
    [player, 'Please set up my Ultra in the studio.'],
    [player, 'Please install my Roku Ultra LT in the studio.'],
    [player, 'I have a Roku Ultra and I want you to install my Roku Ultra remote in the studio.'],
    [player, 'Please supply and install a new Roku Ultra in the studio.'],
  ];
  for (const [part, text] of cases) expect(prepare([text], part).plan.lines, text).toEqual([]);
  expect(prepare(['Please install my Sonos Beam in the studio.'], beam, [1], 2).plan.lines).toEqual([]);
});

it('honors uncited reversals of installation without canceling labor when equipment sales are declined', () => {
  const setup = 'Please install my Sonos Beam in the studio.';
  for (const correction of [
    'Leave the Sonos Beam alone.', 'Skip the soundbar.', 'I will do it myself.',
    'Hold off on that setup.', 'Actually it is the Beam Ultra.', 'Do not install it.', 'Never mind.',
  ]) expect(prepare([setup, correction]).plan.lines, correction).toEqual([]);
  const laborOnly = [setup, 'Please do not sell me any equipment.'];
  expect(prepare(laborOnly).plan.lines).toHaveLength(1);
  expect(prepare(laborOnly, beam, [1, 2]).plan.lines).toHaveLength(1);
});

it('uses catalog installation and programming minutes with no equipment charge in a labor-only rehearsal', async () => {
  await resetDb();
  setProposalsContext(undefined);
  try {
    await os();
    for (const part of [player, arc]) {
      await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,model,category,
        pricing_status,search_text,cost_cents,price_cents,labor_hours,created_at,updated_at)
        values(${part.productId},'protech',${part.name},${part.manufacturer},${part.sku},${part.sku.toLowerCase().replace(/[^a-z0-9]/g,'')},
          ${part.model},${part.category},'verified',${part.name.toLowerCase()},${part.costCents},${part.priceCents},${part.laborHoursPerUnit},'2026','2026')`);
    }
    const transcript = [
      'We purchased one Roku Ultra player and we need you to connect our Roku Ultra in the studio.',
      'I already own a black Sonos Arc Ultra and I want you to set up my Sonos Arc Ultra in the studio.',
      'Only installation labor, no equipment sales. Our leads are already connected.',
    ].join('\n');
    const { report, content } = await estimate(db, {
      id: 'local-rehearsal', apiKey: '', blind: true, transcript, recordedAt: null, excludeQuoteId: null,
      deadline: Date.now() + 30000, match: { customerId: null, name: null, site: '', reason: 'Synthetic rehearsal' },
      fetch: async () => { throw new Error('No paid calls'); },
      rehearsal: () => ({
        title: 'Studio setup', summary: 'Set up the client equipment.', scope: 'Connect the player and soundbar.',
        requirements: [], items: [], searches: [], laborEvidence: [], options: [], prewire: [], questions: [], assumptions: [],
        clientInstallations: [player, arc].map((p, i) => ({ productId: p.productId, quantity: 1, room: 'Studio', cites: [i + 1] })),
      }),
    });
    expect(report.equipmentCents).toBe(0);
    expect(report.laborMinutes).toMatchObject({ installation: 45, programming: 50 });
    expect(content.lines.filter(l => l.clientSupplied)).toMatchObject([
      { sku: player.sku, priceCents: 0, deviceLabor: { installMinutes: 20, programmingMinutes: 30 } },
      { sku: arc.sku, priceCents: 0, deviceLabor: { installMinutes: 25, programmingMinutes: 20 } },
    ]);
  } finally {
    setProposalsContext(undefined);
  }
});
