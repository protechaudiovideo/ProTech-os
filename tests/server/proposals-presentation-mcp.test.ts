import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog } from '@shared/schema';
import { setProposalsContext } from '../../server/proposals';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens, listTools } from './projects/bot-tools';

beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
});

const readName = 'proposals_proposal';
const editName = 'proposals_edit_proposal';
const mirror = (token: string, name: string) =>
  request(app).post('/api/agent/tools/' + name).set('Authorization', 'Bearer ' + token);

async function call(token: string, name: string, args: object) {
  const response = await request(app).post('/mcp')
    .set('Authorization', 'Bearer ' + token)
    .set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    .expect(200);
  expect(response.body.error).toBeUndefined();
  expect(response.body.result.isError).not.toBe(true);
  return JSON.parse(response.body.result.content[0].text);
}

it('advertises read-only client display lookup and strict partial changes on the existing tools', async () => {
  const { mint } = await botTokens('Presentation reviewer', 'admin');
  const reader = await mint(['proposals:read']);
  const writer = await mint(['proposals:write']);
  const reads = await listTools(reader);
  expect(reads.find(t => t.name === readName)?.inputSchema).toMatchObject({
    properties: { presentationOnly: { type: 'boolean' } }, additionalProperties: false,
  });
  expect(reads.map(t => t.name)).not.toContain(editName);
  const editSchema = (await listTools(writer)).find(t => t.name === editName)?.inputSchema;
  expect(editSchema).toMatchObject({
    properties: { presentation: { additionalProperties: false, minProperties: 1, properties: {
      groupBySystem: { type: 'boolean' }, showGroupTotals: { type: 'boolean' }, showSystemTotals: { type: 'boolean' },
      showItemPrices: { type: 'boolean' }, showLaborHours: { type: 'boolean' }, showDiscount: { type: 'boolean' },
      showQuantity: { type: 'boolean' }, showImages: { type: 'boolean' }, showModelNumbers: { type: 'boolean' },
      showDescriptions: { type: 'boolean' }, showOptionalPrices: { type: 'boolean' }, separateLabor: { type: 'boolean' },
      showUnitPrices: { type: 'boolean' }, showExtendedPrices: { type: 'boolean' },
      discountAsPercent: { type: 'boolean' }, showSubtotal: { type: 'boolean' }, allowPdfDownload: { type: 'boolean' },
    } } },
  });
  const read = { quoteId: 'missing-id', presentationOnly: true };
  await mirror(reader, readName).send(read).expect(404);
  await mirror(reader, readName).send({ ...read, presentation: {} }).expect(400);
  const edit = { quoteId: read.quoteId, revision: 0, requestId: 'presentation-validate' };
  await mirror(reader, editName).send({ ...edit, presentation: { showItemPrices: true } }).expect(403);
  for (const presentation of [{}, { allowPdfDownload: 'true' }, { showItemPrices: 'false' }, { showItemPrices: true, discountBps: 500 }]) {
    await mirror(writer, editName).send({ ...edit, presentation }).expect(400);
  }
  await mirror(writer, editName).send({ ...edit, expiresOn: '2030-02-01' }).expect(400);
});

async function draftFixture() {
  const owner = await createUser({ role: 'admin', email: 'proposal-owner@example.test' });
  const session = await loggedIn(owner.email);
  const editor = await createUser({ role: 'project_manager', email: 'proposal-editor@example.test' });
  const mint = async (scopes: string[]) => (await session.post('/api/admin/tokens')
    .send({ name: 'Display settings', userId: editor.id, scopes }).expect(201)).body.token as string;
  const reader = await mint(['proposals:read']);
  const writer = await mint(['proposals:write']);
  const workspace = '/api/proposals/workspace';
  const run = async (command: object) => {
    const { revision } = (await session.get(workspace).expect(200)).body;
    return (await session.post(workspace).send({ revision, command }).expect(200)).body.selectedId;
  };
  const clientId = await run({ type: 'client.save', client: { name: 'Fixture residence' } });
  const opportunityId = await run({ type: 'opportunity.create', clientId, name: 'Audio' });
  const quoteId = await run({ type: 'quote.create', opportunityId });
  const read = (id = quoteId) => call(reader, readName, { quoteId: id, presentationOnly: true });
  return { session, run, opportunityId, quoteId, read, reader, writer };
}

it('distinguishes editable defaults from unavailable D-Tools display settings', async () => {
  const { quoteId, read, writer } = await draftFixture();
  const draft = await read();
  expect(draft.quote.resolvedPresentation).toMatchObject({
    groupBy: 'location', groupBySystem: true, showGroupTotals: true, showSystemTotals: true,
    showItemPrices: false, showUnitPrices: false, showExtendedPrices: false, showOptionalPrices: true,
    showLaborHours: false, showQuantity: true,
  });
  const edit = { quoteId, revision: draft.revision, requestId: 'discount-only', presentation: { showDiscount: false } };
  await call(writer, editName, edit);
  const changed = await read();
  expect(changed.quote.presentation).toEqual({ ...draft.quote.presentation, showDiscount: false });
  expect(changed.quote.resolvedPresentation.showItemPrices).toBe(false);
  await db.execute(sql`UPDATE proposals.quotes SET source='dtools', dtools_id='archived' WHERE id=${quoteId}`);
  const imported = await read();
  expect(imported).toMatchObject({ editable: false, quote: { presentation: null, resolvedPresentation: null } });
  await mirror(writer, editName).send({ ...edit, revision: imported.revision, requestId: 'imported-copy' }).expect(409);
});

it('changes only requested display settings on one draft, preserves prices and blocks stale and published edits', async () => {
  const { session, run, opportunityId, quoteId, read, reader, writer } = await draftFixture();
  const otherId = await run({ type: 'quote.create', opportunityId });
  const initial = {
    groupBy: 'system', groupBySystem: false, showUnitPrices: true, showExtendedPrices: true,
    showItemPrices: false, showLaborHours: false,
  };
  await run({ type: 'quote.save', quoteId, patch: {
    presentation: initial, discountBps: 500,
    lines: [{ id: 'speaker', name: 'Ceiling speaker', quantity: 2, priceCents: 25000,
      costCents: 15000, laborHours: 0.5, location: 'Kitchen', system: 'Audio', description: 'Visible detail' },
    { id: 'option', name: 'Bluetooth adapter', quantity: 1, priceCents: 5000,
      optional: true, selected: false, location: 'Kitchen', system: 'Audio' }],
  } });
  const original = await read();
  const untouched = await read(otherId);
  expect(original).toMatchObject({ editable: true, quote: { id: quoteId, presentation: initial } });
  expect(JSON.stringify(original)).not.toMatch(/costCents|lines|totals|customerDocument/);
  const full = async () => (await mirror(reader, readName).send({ quoteId }).expect(200)).body.result;
  const before = await full();
  expect(before.customerDocument.groups[0].items[0]).not.toHaveProperty('unitPriceCents');
  const edit = { quoteId, revision: original.revision, requestId: 'visibility-one', presentation: { showItemPrices: true } };
  const saved = await call(writer, editName, edit);
  const visible = { ...initial, showItemPrices: true };
  expect(saved.quote.presentation).toMatchObject(visible);
  expect((await mirror(writer, editName).send(edit).expect(200)).body.result.replayed).toBe(true);
  await mirror(writer, editName).send({ ...edit, presentation: { showItemPrices: false } }).expect(409);
  await mirror(writer, editName).send({ ...edit, requestId: 'visibility-stale' }).expect(409);
  const reread = await read();
  expect(reread.quote.presentation).toEqual({ ...original.quote.presentation, showItemPrices: true });
  expect(reread.quote.resolvedPresentation).toMatchObject(visible);
  expect(reread.quote.expiresOn).toEqual(original.quote.expiresOn);
  expect((await read(otherId)).quote).toEqual(untouched.quote);
  const after = await full();
  expect(after.quote.lines).toEqual(before.quote.lines);
  expect(after.quote.discountBps).toBe(500);
  expect(after.totals).toEqual(before.totals);
  expect(after.customerDocument.groups[0].items[0]).toMatchObject({ unitPriceCents: 25000, extendedCents: 50000 });
  expect(after.customerDocument.groups[0].items[0]).not.toHaveProperty('laborHours');
  expect((await call(reader, 'proposals_history', { quoteId })).publications).toEqual([]);
  const events = await db.execute(sql`SELECT ref_id FROM proposals.activity WHERE kind = 'agent.quote_edit'`);
  expect(events.rows).toEqual([{ ref_id: quoteId }]);
  expect((await db.select().from(auditLog).where(eq(auditLog.action, 'tool.' + editName))).length).toBeGreaterThan(0);

  for (const presentation of [
    { showItemPrices: false, showUnitPrices: true }, { showSystemTotals: true },
    { groupBySystem: true, groupBy: 'system' }, { showDiscount: false, discountAsPercent: true },
  ]) {
    await mirror(writer, editName).send({ quoteId, revision: reread.revision, requestId: 'invalid-display', presentation }).expect(422);
  }
  expect(reread.quote.resolvedPresentation.allowPdfDownload).toBe(false);
  const byRoom = {
    allowPdfDownload: true,
    groupBy: 'location', groupBySystem: true, showGroupTotals: true, showSystemTotals: true, showQuantity: true,
    showItemPrices: false, showUnitPrices: false, showExtendedPrices: false, showOptionalPrices: true,
    showDiscount: false, showSubtotal: true, separateLabor: false, showImages: false, showDescriptions: false,
  };
  await call(writer, editName, { quoteId, revision: reread.revision, requestId: 'grouped-per-room', presentation: byRoom });
  const grouped = await read();
  expect(grouped.quote.presentation).toMatchObject({ ...byRoom, showLaborHours: false });
  const groupedDoc = (await full()).customerDocument;
  expect(groupedDoc.groups[0]).toMatchObject({
    label: 'Kitchen', subtotalCents: 50000, systemTotals: [{ label: 'Audio', subtotalCents: 50000 }],
    items: [{ quantity: 2, description: '' }],
  });
  expect(groupedDoc.options[0]).toMatchObject({ name: 'Bluetooth adapter', extendedCents: 5000 });
  expect(groupedDoc.totals).not.toHaveProperty('discountCents');
  expect(groupedDoc.groups[0].items[0]).not.toHaveProperty('unitPriceCents');
  expect(groupedDoc.groups[0].items[0]).not.toHaveProperty('extendedCents');
  expect(groupedDoc.totals.totalCents).toBe(before.totals.totalCents);
  const enabled = await call(writer, editName, { ...edit, revision: grouped.revision, requestId: 'show-again' });
  const final = { ...byRoom, showItemPrices: true, showExtendedPrices: true, showLaborHours: false };
  expect(enabled.quote.presentation).toMatchObject(final);
  expect((await full()).customerDocument.groups[0].items[0]).toMatchObject({ extendedCents: 50000 });
  const view = (await session.get('/api/proposals/proposals?quoteId=' + quoteId).expect(200)).body.current;
  const shown = await session.post('/api/proposals/proposals')
    .send({ quoteId, expectedFingerprint: view.fingerprint, action: 'present' }).expect(201);
  const frozen = await call(reader, 'proposals_snapshot', { publicationId: shown.body.publication.id });
  expect(frozen).toMatchObject({ presentation: final, expiresOn: original.quote.expiresOn });
  const locked = await read();
  expect(locked.editable).toBe(false);
  await mirror(writer, editName).send({ ...edit, revision: locked.revision, requestId: 'display-locked' }).expect(409);
});
