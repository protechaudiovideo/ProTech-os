import { describe, expect, it } from 'vitest';
import { verifySpecialtyMatches, type EstimateOptions, type EstimatePass } from '../../server/proposals/consultations/estimate-ai';

const stock = (id: string, maker: string) => ({
  id, manufacturer: maker, model: id, sku: id, name: maker + ' Wiring Jacks (8-Pack)', category: 'Wiring',
});
const one = stock('demo-A84', 'Harbor');
const other = stock('demo-B84', 'Valley');
type Sale = [string, number, string, (typeof one)?];

async function verify(rows: Sale[], previous?: EstimatePass) {
  const products = [one, other];
  const entries = products.map(p => ({ ...p, unit: 'Each', supplier: 'Test', priceCents: 8000, costCents: 4000,
    labor: 0.5, image: '', coreImage: null, active: true, discontinued: false, pricingStatus: 'verified', taxable: true }));
  const db = { execute: async () => ({ rows: entries }), select: () => ({ from: async () => [] }) };
  const transcript = rows.map(([text]) => text).join('\n');
  const selection: NonNullable<EstimateOptions['selection']> = { model: 'test', passes: 1, lookups: 0, items: [], requirements: [] };
  const opts = { db, transcript, standards: {}, selection, apiKey: '', rulesText: '', signal: new AbortController().signal,
    onUsage: async () => { throw new Error('No model access'); } } as unknown as EstimateOptions;
  const prior = previous ?? { plan: { title: 'Test', summary: 'Test', scope: 'Test', assumptions: [], lines: [], rooms: [],
    openQuestions: [], labor: [], finished: false }, evidence: [], searches: [] };
  const items = rows.map(([, quantity, room, p = one], n) => ({
    productId: p.id, quantity, room, citations: ['[' + (n + 1) + ']'], basis: 'requested' as const, system: 'Wiring', reason: '',
  }));
  const result = await verifySpecialtyMatches(opts, prior, products.map(p => ({ ...p, preferredFor: [] })), items);
  return { ...result, decisions: selection.items.map(i => i.decision) };
}

const den: Sale = ['Order four Harbor jacks for the den.', 4, 'Den'];
const loft: Sale = ['Order four Harbor jacks for the loft.', 4, 'Loft'];

describe('multiple locations with separate count evidence', () => {
  it('holds redundant rounded packs even across separate sentences, leaving independent products intact', async () => {
    const draft = await verify([den, ['Order four Valley jacks for the hall.', 4, 'Hall', other], loft]);
    expect(draft.plan.lines.map(l => [l.room,l.quantity])).toEqual([['Hall', 1]]);
    expect(draft.evidence.map(e => e.lineKey)).toEqual(draft.plan.lines.map(l => l.key));
    expect(draft.decisions).toEqual(['package quantity', 'verified', 'package quantity']);
    expect(draft.plan.openQuestions.join(' ')).toMatch(/packs/i);
    expect(draft.plan.finished).toBe(false);
  });

  it.each(['a Harbor jack', 'one Harbor jack', 'a single Harbor jack'])('recognizes a loose unit in “%s”', async label => {
    const d = await verify([['Order ' + label + ' in the den.', 1, 'Den'], loft]);
    expect(d.plan.lines).toHaveLength(0);
    expect(d.decisions).toEqual(['package quantity', 'package quantity']);
  });

  it('holds a split even when the reading has already converted each room into sale counts', async () => {
    const d = await verify([[den[0], 1, 'Den'], [loft[0], 1, 'Loft']]);
    expect(d.plan.lines).toHaveLength(0);
    expect(d.evidence).toHaveLength(0);
  });

  it('does not reduce two packs to one when the combined demand is nine', async () => {
    const d = await verify([den, ['Order five Harbor jacks for the loft.', 5, 'Loft']]);
    expect(d.plan.lines.map(l => l.quantity)).toEqual([1, 1]);
  });

  it('does not turn explicitly ordered per-room packs into shared parts', async () => {
    const d = await verify([['Order a pack of Harbor jacks for the den.', 1, 'Den'],
      ['Order two packs of Harbor jacks for the loft.', 2, 'Loft']]);
    expect(d.plan.lines.map(l => l.quantity)).toEqual([1, 2]);
  });

  it('checks aggregate rounding even if no pair alone would waste a full pack', async () => {
    const d = await verify([['Order five Harbor jacks for the den.', 5, 'Den'],
      ['Order five Harbor jacks for the loft.', 5, 'Loft'], ['Order six Harbor jacks for the hall.', 6, 'Hall'],
      ['Order three packs of Harbor jacks for the shed.', 3, 'Shed']]);
    expect(d.plan.lines.map(l => [l.room, l.quantity])).toEqual([['Shed', 3]]);
  });

  it('preserves the existing sale while holding a later correction that would round up twice', async () => {
    const first = await verify([den]);
    first.plan.pendingProducts = [{ name: one.name, query: one.name, status: 'needs_review', productId: one.id,
      evidence: loft[0], room: 'Loft', quantity: 1 }];
    const d = await verify([loft], first);
    expect(d.plan.lines.map(l => [l.room, l.quantity])).toEqual([['Den', 1]]);
    expect(d.evidence).toEqual(first.evidence);
    expect(d.decisions).toEqual(['package quantity']);
    expect(d.plan.openQuestions.join(' ')).toMatch(/packs/i);
  });
});
