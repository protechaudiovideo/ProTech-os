import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { calculateQuote } from '@shared/proposals/calc';
import type { DraftPlan } from '@shared/schema/consultations';
import { customers } from '@shared/schema/core';
import { setProposalsContext } from '../../server/proposals';
import { materializeDraft } from '../../server/proposals/consultations/materialize';
import * as actions from '../../server/proposals/os/actions';
import { os, systemPrincipal } from '../../server/proposals/os/context';
import { getQuote, getTenant, listQuotes } from '../../server/proposals/services/repo';
import { executeMutation } from '../../server/proposals/services/workspace';
import { createUser, db, resetDb } from './helpers';

const plan: DraftPlan = {
  title: 'Network installation',
  summary: '',
  scope: 'Install and configure two access points.',
  rooms: ['Hall'],
  estimateTaxBps: 0,
  assumptions: [],
  openQuestions: [],
  finished: true,
  lines: [
    {
      key: 'L1',
      source: 'catalog',
      productId: 'ap',
      name: 'UniFi Access Point',
      sku: 'U7-PRO',
      model: 'U7-PRO',
      manufacturer: 'Ubiquiti',
      category: 'Network',
      system: 'Network',
      room: 'Hall',
      quantity: 2,
      note: '',
      laborHoursPerUnit: 0.5,
      costCents: 10000,
      priceCents: 12000,
      msrpCents: null,
      taxable: true,
      imageUrl: '',
    },
  ],
  labor: [{ key: 'task-network', description: 'Programming', room: 'Hall', hours: 2, note: '' }],
};

async function fixture() {
  await resetDb();
  setProposalsContext(undefined);
  const { ctx, tenantId } = await os();
  const [customer] = await db.insert(customers).values({ displayName: 'Test client' }).returning();
  const input = {
    consultationId: randomUUID(),
    runId: randomUUID(),
    customerId: customer!.id,
    plan,
    opportunityId: null,
    previousQuoteId: null,
  };
  const read = async (id: string) => (await getQuote(ctx.db, tenantId, id))!;
  const revision = async () => (await getTenant(ctx.db, tenantId)).revision;
  const count = async () => (await listQuotes(ctx.db, tenantId)).length;
  return { ctx, tenantId, input, read, revision, count };
}

it('redelivers one priced proposal per run with stable equipment, labor and fee IDs', async () => {
  const { input, read, revision, count } = await fixture();
  const first = await materializeDraft(db, input);
  const quote = await read(first.quoteId);
  expect(quote.lines).toMatchObject([
    { ruleKey: 'unifi_markup', priceCents: 14000, quantity: 2 },
    { kind: 'labor', priceCents: 29500, quantity: 2 },
    { ruleKey: 'pm', priceCents: 4660 },
    { ruleKey: 'mobilization', priceCents: 11505 },
  ]);
  const total = calculateQuote(quote);
  expect(total).toMatchObject({ hours: 3, standaloneLaborCents: 59000, totalCents: 132665 });
  const version = await revision();
  const retry = await materializeDraft(db, structuredClone(input));
  expect(retry).toEqual({ ...first, changes: [] });
  expect(await count()).toBe(1);
  expect(await revision()).toBe(version);
  const replayed = await read(retry.quoteId);
  expect(replayed.lines).toEqual(quote.lines);
  expect(calculateQuote(replayed)).toEqual(total);

  // Altering a run in place still fails the normal workspace fingerprint check.
  await expect(materializeDraft(db, { ...input, plan: { ...plan, scope: 'Other work' } })).rejects.toMatchObject({
    code: 'idempotency_conflict',
  });
  const next = { ...input, runId: randomUUID(), previousQuoteId: quote.id, opportunityId: first.opportunityId };
  const [a, b] = await Promise.all([materializeDraft(db, next), materializeDraft(db, next)]);
  expect(a.quoteId).toBe(b.quoteId);
  expect(a.newVersion).toBe(true);
  expect(await count()).toBe(2);
  const redraft = await read(a.quoteId);
  expect(redraft.lines[0]!.id).not.toBe(quote.lines[0]!.id);
  expect(calculateQuote(redraft).totalCents).toBe(total.totalCents);
  expect(await read(first.quoteId)).toEqual(quote);
});

it('rolls back the unpriced save and its receipt when pricing fails, then retries cleanly', async () => {
  const { input, count, revision, read } = await fixture();
  const before = await revision();
  const fail = vi.spyOn(actions, 'applyRules').mockRejectedValueOnce(new Error('Interrupted before pricing'));
  try {
    await expect(materializeDraft(db, input)).rejects.toThrow('Interrupted before pricing');
  } finally {
    fail.mockRestore();
  }
  expect(await count()).toBe(0);
  expect(await revision()).toBe(before);
  const retry = await materializeDraft(db, input);
  expect(calculateQuote(await read(retry.quoteId)).totalCents).toBe(132665);
  expect(await count()).toBe(1);
});

it('never reapplies pricing over an owner edit made before the worker linked the quote', async () => {
  const { ctx, tenantId, input, revision, read } = await fixture();
  const { quoteId } = await materializeDraft(db, input);
  const owner = await createUser({ email: 'owner@example.test', role: 'admin' });
  const principal = { ...systemPrincipal(tenantId, 'Owner'), userId: owner.id };
  const lines = (await read(quoteId)).lines.map((line) =>
    line.kind === 'labor' ? { ...line, priceCents: 18000 } : line,
  );
  await executeMutation(ctx, principal, {
    revision: await revision(),
    command: { type: 'quote.save', quoteId, patch: { summary: 'Reviewed', lines } },
  });
  const edited = await read(quoteId);
  expect(edited.lines[1]!.priceCents).toBe(18000);
  expect((await materializeDraft(db, input)).quoteId).toBe(quoteId);
  expect(await read(quoteId)).toEqual(edited);
});
