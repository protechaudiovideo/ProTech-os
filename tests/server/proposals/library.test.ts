// The proposals library (Ben's decisions D-01, D-02, D-03, D-17).
import { describe, expect, it } from 'vitest';
import { buildCustomerDocument } from '@shared/proposals/document';
import { api, makeEnv, makeOwner, run, scaffoldQuote, ws } from './helpers';

describe('proposals library', () => {
  it('D-01: named labor rates; new proposals start with the default; existing ones keep their rate', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const before = await scaffoldQuote(env, owner, 'Before the library');
    expect((await ws(env, owner)).quotes.find((q) => q.id === before.quoteId)!.laborRateCents).toBe(12_500); // Fieldline's default

    const standard = (await run(env, owner, { type: 'library.save', item: { kind: 'labor_rate', name: 'Standard', isDefault: true, data: { rateCents: 29_500, costCents: 9_000 } } })).selectedId!;
    await run(env, owner, { type: 'library.save', item: { kind: 'labor_rate', name: 'Change orders', data: { rateCents: 15_000, costCents: 9_000 } } });
    const quoteId = (await run(env, owner, { type: 'quote.create', opportunityId: before.opportunityId })).selectedId!;
    let w = await ws(env, owner);
    const q = w.quotes.find((x) => x.id === quoteId)!;
    expect([q.laborRateCents, q.laborCostCents, q.laborRateName]).toEqual([29_500, 9_000, 'Standard']);
    expect(w.quotes.find((x) => x.id === before.quoteId)!.laborRateCents).toBe(12_500);

    // Editing the library later does not reprice the proposal.
    await run(env, owner, { type: 'library.save', item: { id: standard, kind: 'labor_rate', name: 'Standard', isDefault: true, data: { rateCents: 31_000, costCents: 9_500 } } });
    w = await ws(env, owner);
    expect(w.quotes.find((x) => x.id === quoteId)!.laborRateCents).toBe(29_500);
    expect(w.library.filter((i) => i.kind === 'labor_rate').map((i) => [i.name, i.isDefault])).toEqual([
      ['Change orders', false],
      ['Standard', true],
    ]);

    // A second default replaces the first; a retired rate is no longer the default.
    const co = w.library.find((i) => i.name === 'Change orders')!.id;
    await run(env, owner, { type: 'library.save', item: { id: co, kind: 'labor_rate', name: 'Change orders', isDefault: true, data: { rateCents: 15_000, costCents: 9_000 } } });
    expect((await ws(env, owner)).library.filter((i) => i.isDefault).map((i) => i.name)).toEqual(['Change orders']);
    await run(env, owner, { type: 'library.retire', itemId: co, kind: 'labor_rate', retired: true });
    w = await ws(env, owner);
    expect(w.library.find((i) => i.id === co)).toMatchObject({ isDefault: false });
    expect(w.library.find((i) => i.id === co)!.retiredAt).not.toBeNull();
    const plain = (await run(env, owner, { type: 'quote.create', opportunityId: before.opportunityId })).selectedId!;
    expect((await ws(env, owner)).quotes.find((x) => x.id === plain)!.laborRateCents).toBe(12_500);
  });

  it('D-02: payment options with any percentages that total 100%', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const bad = await api(env, owner, 'POST', '/api/workspace', {
      command: { type: 'library.save', item: { kind: 'payment_option', name: 'Broken', data: { milestones: [{ id: 'a', label: 'A', basisPoints: 6_000 }] } } },
      revision: (await ws(env, owner)).revision,
    });
    expect(bad.status).toBe(422);

    const milestones = [
      { id: 'prewire', label: 'Prewire', basisPoints: 3_000, due: 'Before prewire' },
      { id: 'trim', label: 'Trim', basisPoints: 3_000, due: 'Before trim' },
      { id: 'install', label: 'Install', basisPoints: 3_000, due: 'Before install' },
      { id: 'final', label: 'Final', basisPoints: 1_000, due: 'On completion' },
    ];
    await run(env, owner, { type: 'library.save', item: { kind: 'payment_option', name: 'Whole home 30/30/30/10', isDefault: true, data: { milestones } } });
    await run(env, owner, { type: 'library.save', item: { kind: 'payment_option', name: 'Design fee', data: { milestones: [{ id: 'design', label: 'Design fee', basisPoints: 10_000, due: '' }] } } });
    const { quoteId } = await scaffoldQuote(env, owner);
    const q = (await ws(env, owner)).quotes.find((x) => x.id === quoteId)!;
    expect(q.paymentSchedule.map((m) => [m.label, m.basisPoints])).toEqual([
      ['Prewire', 3_000],
      ['Trim', 3_000],
      ['Install', 3_000],
      ['Final', 1_000],
    ]);
    // The proposal can still be adjusted after picking an option.
    await run(env, owner, { type: 'quote.save', quoteId, patch: { paymentSchedule: [{ id: 'deposit', label: 'Deposit', basisPoints: 10_000, due: '' }] } });
    expect((await ws(env, owner)).quotes.find((x) => x.id === quoteId)!.paymentSchedule).toHaveLength(1);
  });

  it('D-03/D-17: service plans with monthly and annual prices; default plans go on new proposals', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    await run(env, owner, {
      type: 'library.save',
      item: { kind: 'service_plan', name: 'Priority', isDefault: true, data: { description: 'Remote and on-site support', monthlyCents: 9_900, annualCents: 99_000, terms: 'Billed monthly or yearly' } },
    });
    await run(env, owner, { type: 'library.save', item: { kind: 'service_plan', name: 'Signature', data: { monthlyCents: 29_900, annualCents: 299_000 } } });
    const { quoteId } = await scaffoldQuote(env, owner);
    const w = await ws(env, owner);
    const q = w.quotes.find((x) => x.id === quoteId)!;
    expect(q.supportPlans.map((p) => [p.name, p.monthlyCents, p.annualCents, p.selected])).toEqual([['Priority', 9_900, 99_000, false]]);

    // The customer document shows the annual price when there is one, and stays as before when not.
    const src = (content: typeof q) => ({ content, number: q.number, version: q.version, expiresOn: q.expiresOn, projectName: 'Test', company: w.company, client: w.clients[0]! }) as never;
    const doc = buildCustomerDocument(src(q));
    expect(doc.supportPlans[0]).toMatchObject({ name: 'Priority', monthlyCents: 9_900, annualCents: 99_000 });
    const noAnnual = buildCustomerDocument(src({ ...q, supportPlans: [{ ...q.supportPlans[0]!, annualCents: 0 }] }));
    expect(Object.keys(noAnnual.supportPlans[0]!)).not.toContain('annualCents');
  });

  it('rejects stale library edits like any other record', async () => {
    const env = await makeEnv();
    const owner = await makeOwner(env);
    const id = (await run(env, owner, { type: 'library.save', item: { kind: 'labor_rate', name: 'Standard', data: { rateCents: 29_500 } } })).selectedId!;
    const stale = (await ws(env, owner)).revision;
    await run(env, owner, { type: 'library.save', item: { id, kind: 'labor_rate', name: 'Standard rate', data: { rateCents: 29_500 } } });
    const r = await api(env, owner, 'POST', '/api/workspace', { command: { type: 'library.save', item: { id, kind: 'labor_rate', name: 'Other', data: { rateCents: 1 } } }, revision: stale });
    expect(r.status).toBe(409);
    const wrongKind = await api(env, owner, 'POST', '/api/workspace', { command: { type: 'library.retire', itemId: id, kind: 'service_plan', retired: true }, revision: (await ws(env, owner)).revision });
    expect(wrongKind.status).toBe(404);
  });
});
