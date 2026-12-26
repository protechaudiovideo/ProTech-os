import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { expect, it } from 'vitest';
import { calculateQuote } from '@shared/proposals/calc';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { customers } from '@shared/schema/core';
import { loadContext } from '../../server/engineering/context';
import { setProposalsContext } from '../../server/proposals';
import { DRAFTER_PRINCIPAL, linesFromPlan, materializeDraft } from '../../server/proposals/consultations/materialize';
import { os, systemPrincipal } from '../../server/proposals/os/context';
import { getQuote, getTenant } from '../../server/proposals/services/repo';
import { executeMutation } from '../../server/proposals/services/workspace';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const display: DraftLine = {
  key: 'sold',
  source: 'pricelist',
  productId: 'screen',
  name: 'Display',
  manufacturer: 'Example',
  model: 'D-55',
  sku: 'D-55',
  category: 'Displays',
  quantity: 2,
  room: 'Den',
  system: 'Video',
  note: '',
  priceCents: 50000,
  costCents: 30000,
  laborHoursPerUnit: 1.5,
  taxable: true,
  msrpCents: null,
  imageUrl: '',
};
const existing: DraftLine = {
  ...display,
  key: 'existing',
  clientSupplied: true,
  quantity: 1,
  priceCents: 0,
  costCents: 0,
  note: 'Client-supplied display. Installation only.',
};
const plan: DraftPlan = {
  title: 'Displays',
  summary: 'Install the displays.',
  scope: 'Install and test.',
  assumptions: [],
  rooms: ['Den'],
  lines: [existing, display],
  labor: [],
  openQuestions: [],
  finished: true,
};

async function draft() {
  await resetDb();
  setProposalsContext(undefined);
  const { ctx, tenantId } = await os();
  const admin = await createUser({ email: 'owner@example.test', role: 'admin' });
  const session = await loggedIn(admin.email);
  const [customer] = await db
    .insert(customers)
    .values({ displayName: 'Client', email: 'client@example.test' })
    .returning();
  await db.execute(sql`insert into proposals.products (id,tenant_id,name,sku,sku_norm,manufacturer,manufacturer_norm,model,
    cost_cents,price_cents,pricing_status,created_at,updated_at) values
    ('screen','protech','Display','D-55','d-55','Example','example','D-55',30000,50000,'verified','today','today')`);
  const { quoteId } = await materializeDraft(db, {
    consultationId: randomUUID(),
    runId: randomUUID(),
    customerId: customer!.id,
    plan,
    previousQuoteId: null,
    opportunityId: null,
  });
  const read = async (id = quoteId) => (await getQuote(ctx.db, tenantId, id))!;
  const revision = async () => Number((await getTenant(ctx.db, tenantId)).revision);
  return { admin, session, quoteId, read, revision, ctx, tenantId };
}

it('requires a zero-price catalog-backed installation and never infers ownership from notes', () => {
  for (const patch of [{ priceCents: 1 }, { costCents: 1 }, { source: 'catalog' as const }, { productId: '' }]) {
    expect(() => linesFromPlan({ ...plan, lines: [{ ...existing, ...patch }] })).toThrow(/client-supplied/i);
  }
  const [ordinary] = linesFromPlan({ ...plan, lines: [{ ...existing, clientSupplied: undefined }] });
  expect(ordinary).not.toHaveProperty('clientSupplied');
});

it('keeps ownership on same-job versions and old-client edits, and rejects spoofing by editors, tokens and portal choices', async () => {
  const { admin, session, quoteId, read, revision, ctx, tenantId } = await draft();
  const quote = await read();
  const [owned, sold] = quote.lines;
  const save = (lines: object[]) => ({ type: 'quote.save', quoteId, patch: { lines } });
  const send = async (command: object) =>
    session.post('/api/proposals/workspace').send({ command, revision: await revision() });
  const edit = quote.lines.map((l) => (l.id === sold!.id ? { id: l.id, quantity: 3 } : { id: l.id }));
  expect((await send(save(edit))).status).toBe(200);
  const updated = await read();
  expect(updated.lines[0]).toEqual(owned);
  expect(updated.lines[1]).toMatchObject({ quantity: 3, priceCents: 50000 });
  const copy = await send({ type: 'quote.duplicate', quoteId });
  expect(copy.status).toBe(200);
  expect((await read(copy.body.selectedId)).lines).toEqual(updated.lines);
  expect((await send({ type: 'template.save', quoteId, name: 'Reusable' })).status).toBe(409);
  for (const patch of [
    { priceCents: 100 },
    { costCents: 100 },
    { clientSupplied: false },
    { productId: null },
    { model: 'Other' },
    { quantity: 5 },
    { location: 'Porch' },
    { kind: 'labor' },
    { ruleKey: 'extra_parts' },
  ]) {
    expect((await send(save([{ id: owned!.id, ...patch }]))).status).toBe(422);
  }
  const forged = save([{ ...owned, id: 'copy' }]);
  expect((await send(forged)).status).toBe(422);
  const token = (
    await session
      .post('/api/admin/tokens')
      .send({
        userId: admin.id,
        scopes: ['proposals:read', 'proposals:write'],
        name: 'Draft editor',
      })
      .expect(201)
  ).body.token;
  const cmd = save([{ id: sold!.id, clientSupplied: true, costCents: 0, priceCents: 0 }]);
  const attempt = await request(app)
    .post('/api/proposals/workspace')
    .set('Authorization', 'Bearer ' + token)
    .send({ revision: await revision(), command: cmd, requestId: 'cns:spoof:attempt:save' });
  expect(attempt.status, attempt.text).toBe(422);
  expect(attempt.text).toMatch(/client-supplied/i);
  const portal = systemPrincipal(tenantId, 'Client choices');
  portal.scopes.push('client-choices');
  await expect(executeMutation(ctx, portal, { revision: await revision(), command: forged })).rejects.toThrow(
    /client-supplied/i,
  );
  expect(await read()).toEqual(updated);
  const tool = (name: string) =>
    request(app)
      .post('/api/agent/tools/proposals_' + name)
      .set('Authorization', 'Bearer ' + token);
  const version = (
    await tool('new_version')
      .send({ quoteId, revision: await revision(), requestId: 'same-job-version' })
      .expect(200)
  ).body.result;
  expect(version.quote.lines[0]).toMatchObject({ clientSupplied: true, unitPriceCents: 0 });
  expect(version.quote.lines[1]).not.toHaveProperty('clientSupplied');
  const viewed = (await tool('proposal').send({ quoteId: version.selectedId }).expect(200)).body.result;
  expect(viewed.quote.lines[0].clientSupplied).toBe(true);
  expect(viewed.customerDocument.groups[0].items[0].description).toBe(existing.note);
  expect(JSON.stringify(viewed.customerDocument)).not.toContain('clientSupplied');
  await tool('edit_proposal')
    .send({
      quoteId: version.selectedId,
      requestId: 'copy-ownership',
      revision: viewed.revision,
      lineChanges: [{ lineId: sold!.id, clientSupplied: true }],
    })
    .expect(400);
});

it('keeps labor on the client unit while purchasing the sold and ordinary free units of that same SKU', async () => {
  const { session, quoteId, read, revision } = await draft();
  const quote = await read();
  const [owned, sold] = quote.lines;
  expect(owned).toMatchObject({
    clientSupplied: true,
    productId: 'screen',
    priceCents: 0,
    costCents: 0,
    laborHours: 1.5,
  });
  expect(sold).not.toHaveProperty('clientSupplied');
  const totals = calculateQuote(quote);
  expect(totals.hours).toBe(4.5);
  expect(totals.lines[owned!.id]).toMatchObject({ extendedCents: 0, extendedCostCents: 0, laborHundredths: 150 });
  expect(totals.lines[sold!.id]).toMatchObject({ extendedCents: 100000, extendedCostCents: 60000 });
  const engineering = await loadContext(db, quoteId, DRAFTER_PRINCIPAL);
  expect(engineering.lines).toMatchObject([
    { productId: 'screen', clientSupplied: true },
    { productId: 'screen', clientSupplied: false },
  ]);
  const free = { ...owned, id: 'free', clientSupplied: undefined, laborHours: 0 };
  await session
    .post('/api/proposals/workspace')
    .send({
      revision: await revision(),
      command: { type: 'quote.save', quoteId, patch: { lines: [...quote.lines, free] } },
    })
    .expect(200);
  const expectedFingerprint = (await session.get('/api/proposals/proposals?quoteId=' + quoteId).expect(200)).body
    .current.fingerprint;
  const published = await session
    .post('/api/proposals/proposals')
    .send({ quoteId, expectedFingerprint, action: 'present' })
    .expect(201);
  await session
    .post('/api/proposals/proposals/' + published.body.publication.id + '/accept')
    .send({ expectedFingerprint, approverName: 'Client', acknowledgeOffline: true, note: 'Fixture' })
    .expect(200);
  const items = (
    await db.execute<{ line: string; id: string; status: string; list: string }>(sql`
    select l.line_id line, i.id, i.project_id list, i.last_updated_status_1 status, i.who_supplies_item supplier,
      i.in_bin_ready ready, i.qty_required quantity, i.install_hours_per_unit hours
    from projects.items i join core.engineering_material_links l on l.item_id=i.id where l.quote_id=${quoteId}`)
  ).rows;
  expect(items).toHaveLength(3);
  expect(items.find((i) => i.line === owned!.id)).toMatchObject({
    status: 'Client Supplied',
    supplier: 'Client',
    ready: 'N/A',
    quantity: 1,
    hours: 1.5,
  });
  expect(items.find((i) => i.line === sold!.id)).toMatchObject({ status: 'Not Ordered', quantity: 2 });
  expect(items.find((i) => i.line === 'free')).toMatchObject({ status: 'Not Ordered', quantity: 1 });
  const queue = await session.post('/api/agent/tools/purchasing_queue').send({ projectId: items[0]!.list }).expect(200);
  const demand = queue.body.result.items[0].demand;
  expect(demand).toHaveLength(2);
  expect(demand).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ projectItemId: items.find((i) => i.line === sold!.id)!.id, needed: 2 }),
      expect.objectContaining({ projectItemId: items.find((i) => i.line === 'free')!.id, needed: 1 }),
    ]),
  );
});
