// Purchasing (docs/features/purchasing.md, PUR-xxx; plan 5.4, D-37, D-39, D-41): shortage math, vendor routing,
// approval gates, GrokBot's claim/report flow with mismatch detection, the vendor email parsers and inbox, the
// tracking webhook (fake provider), install-date moves, the payment run proposal, and permissions (technicians
// none, project manager edit, bot token scopes).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createHmac } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import {
  balancePayments, balanceSites, customers, jobLifecycle, notifications, paymentRuns, projects as coreProjects, properties, purchaseOrders, purchaseRequests, purchaseShipments, vendorEmails,
} from '@shared/schema';
import * as P from '@shared/schema/projects';
import { packages } from '@shared/schema/protrack';
import { folders, items as stockItems, locations } from '@shared/schema/inventory';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { resetEnvCache } from '../../server/env';
import { resetProjectsApp } from '../../server/projects';
import { addDays, todayLocal } from '../../server/purchasing/context';
import { routeLine, poNameFor, paymentNoteFor, shipToFor } from '../../server/purchasing/vendors';
import { timingFor } from '../../server/purchasing/shortage';
import { compareReport } from '../../server/purchasing/orders';
import { parseVendorEmail } from '../../server/purchasing/email-parse';
import { buildRunLines, currentRunDate, nextRunDate, proposePaymentRun } from '../../server/purchasing/payments';
import { checkInstallDateMoves } from '../../server/purchasing/watch';
import { setTrackingProvider } from '../../server/purchasing/tracking';
import { createPurchaseRequest, isDepositCleared } from '../../server/purchasing/requests';
import { getJobSummary } from '../../server/spine/summary';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const rules = DEFAULT_BUSINESS_RULES;
type Agent = Awaited<ReturnType<typeof loggedIn>>;

async function people() {
  const ben = await createUser({ email: 'ben@example.com', role: 'admin', name: 'Ben Admin' });
  const mike = await createUser({ email: 'mike@example.com', role: 'project_manager', name: 'Mike Manager' });
  const jules = await createUser({ email: 'jules@example.com', role: 'technician', name: 'Jules Tech' });
  return { ben, mike, jules, asBen: await loggedIn('ben@example.com'), asMike: await loggedIn('mike@example.com'), asJules: await loggedIn('jules@example.com') };
}

async function token(asBen: Agent, userId: string, scopes: string[], name = 'GrokBot') {
  const res = await asBen.post('/api/admin/tokens').send({ name, userId, scopes });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.token as string;
}

async function mcp(t: string, name: string, args: Record<string, unknown> = {}) {
  const res = await request(app).post('/mcp').set('Authorization', `Bearer ${t}`).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  const text = String(res.body.result?.content?.[0]?.text ?? res.body.error?.message ?? '');
  return { isError: res.body.result?.isError === true || !!res.body.error, text, json: (() => { try { return JSON.parse(text); } catch { return undefined; } })() };
}

async function toolNames(t: string) {
  const res = await request(app).post('/mcp').set('Authorization', `Bearer ${t}`).set('Accept', 'application/json, text/event-stream').send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  return ((res.body.result?.tools ?? []) as Array<{ name: string }>).map((x) => x.name);
}

/** A D-Tools job for Emil Smith with a materials list installing in 20 days, reconciled with D-Tools. */
async function job(opts: { installInDays?: number; reconciled?: boolean } = {}) {
  const [c] = await db.insert(customers).values({ displayName: 'Emil Smith', firstName: 'Emil', email: 'emil@example.com' }).returning();
  await db.insert(properties).values({ customerId: c!.id, address1: '12 Elm St', city: 'Philadelphia', state: 'PA', postalCode: '19103' });
  const [core] = await db.insert(coreProjects).values({ customerId: c!.id, name: 'Kitchen and theater', number: 'P-68', dtoolsId: 'dt-68', dtoolsStage: 'Accepted' }).returning();
  const install = addDays(todayLocal(), opts.installInDays ?? 20);
  const [list] = await db.insert(P.projects).values({ name: 'Smith materials', dtoolsProjectId: 'dt-68', coreProjectId: core!.id, projectDate: install, clientName: 'Emil Smith' }).returning();
  await db.insert(P.dtoolsDiffReports).values({ projectId: list!.id, trigger: 'import', summary: {}, lines: [], signature: 'x', reconciledAt: opts.reconciled === false ? null : new Date() });
  const line = async (v: Partial<typeof P.items.$inferInsert>) => (await db.insert(P.items).values({ projectId: list!.id, ...v }).returning())[0]!;
  const lines = {
    switch: await line({ itemName: 'Araknis 310 Switch', brand: 'Araknis', modelPartSku: 'AN-310-SW-R-24', qtyRequired: 2, costPerUnit: '300.00', itemType: 'Equipment' }),
    ap: await line({ itemName: 'UniFi U7 Pro', brand: 'Ubiquiti', modelPartSku: 'U7-PRO', qtyRequired: 3, qtyOrdered: 1, lastUpdatedStatus1: 'Ordered', costPerUnit: '189.00', itemType: 'Equipment' }),
    mount: await line({ itemName: 'Sanus VLT7', brand: 'Sanus', modelPartSku: 'VLT7', qtyRequired: 2, vendor: 'Amazon', costPerUnit: '100.00', itemType: 'Equipment' }),
    panel: await line({ itemName: 'Elite Core Panel', qtyRequired: 1, costPerUnit: '50.00' }),
    clientTv: await line({ itemName: 'Samsung 85" TV', qtyRequired: 1, whoSuppliesItem: 'Client' }),
    sundries: await line({ itemName: 'Wire ties', itemType: 'Sundries', qtyRequired: 4, vendor: 'Home Depot', costPerUnit: '5.00' }),
    locker: await line({ itemName: 'HDMI cable', qtyRequired: 1, lastUpdatedStatus1: 'Locker' }),
  };
  return { customer: c!, core: core!, list: list!, lines, install };
}

async function stock(name: string, quantity: number) {
  const [loc] = await db.insert(locations).values({ name: 'Warehouse' }).returning();
  const [folder] = await db.insert(folders).values({ locationId: loc!.id, name: 'Mounts' }).returning();
  await db.insert(stockItems).values({ folderId: folder!.id, name, category: 'equipment', quantity });
}

beforeEach(async () => {
  await resetDb();
  resetProjectsApp();
  setTrackingProvider(null);
});

afterEach(() => {
  delete process.env.PURCHASING_INBOUND_EMAIL_SECRET;
  delete process.env.EASYPOST_API_KEY;
  delete process.env.EASYPOST_WEBHOOK_SECRET;
  delete process.env.OUTBOUND_ENABLED;
  resetEnvCache();
  setTrackingProvider(null);
});

describe('PUR-010..016 vendor routing, PO name, ship-to, payment note, timing', () => {
  it('routes lines with the business rules', () => {
    expect(routeLine({ itemName: 'Araknis 310 Switch', brand: 'Araknis' }, rules)).toMatchObject({ vendor: 'Snap One Partner Store', fallbacks: ['SnapAV.com'] });
    expect(routeLine({ itemName: 'UniFi U7 Pro', brand: 'Ubiquiti' }, rules)).toMatchObject({ vendor: 'Tri-State', fallbacks: ['B&H', 'UniFi Store'], inventoryOnly: false });
    expect(routeLine({ itemName: 'UniFi U7 Pro' }, rules).note).toContain('in stock only');
    expect(routeLine({ itemName: 'Samsung 65" QLED', category: 'TVs' }, rules)).toMatchObject({ vendor: 'Snap One Partner Store', fallbacks: ['Best Buy'] });
    expect(routeLine({ itemName: 'Leon Profile speaker' }, rules)).toMatchObject({ vendor: 'Aurora' });
    expect(routeLine({ itemName: 'Elite Core Panel' }, rules)).toMatchObject({ vendor: null, inventoryOnly: true });
    expect(routeLine({ itemName: 'Sanus VLT7', vendor: 'Amazon' }, rules)).toMatchObject({ vendor: 'Amazon Business' });
    expect(routeLine({ itemName: 'Blank plate', vendor: 'Home Depot' }, rules)).toMatchObject({ vendor: 'Home Depot' });
    expect(routeLine({ itemName: 'Mystery part' }, rules)).toMatchObject({ vendor: null, inventoryOnly: false });
  });

  it('names the PO, picks the ship-to and the payment note', () => {
    expect(poNameFor(rules, { kind: 'residential', displayName: 'Emil Smith' })).toBe('Emil Smith');
    expect(poNameFor(rules, { kind: 'commercial', displayName: 'Jane Doe', companyName: 'Acme Dental' })).toBe('Acme Dental');
    expect(poNameFor(rules, null)).toBe('Business Expenses');
    expect(shipToFor(rules, 'primary', null)).toMatchObject({ label: 'NextFab', address: { line1: '1800 N American St' } });
    expect(shipToFor(rules, 'site', { firstName: 'Emil', address: null }).label).toBe("Emil's House");
    expect(paymentNoteFor(rules, 'Snap One Partner Store', 900_000)).toMatch(/Net 30.*never a card/);
    expect(paymentNoteFor(rules, 'B&H', 600_000)).toMatch(/split across cards/);
    expect(paymentNoteFor(rules, 'B&H', 40_000)).not.toMatch(/split/);
  });

  it('works out order-by dates from the order timing (T-14 / T-4 / T-2)', () => {
    const today = '2026-12-12';
    expect(timingFor(null, rules, today)).toMatchObject({ state: 'no_date' });
    expect(timingFor('2027-01-30', rules, today)).toMatchObject({ state: 'later', orderBy: '2027-01-16', courier: false });
    expect(timingFor('2026-12-30', rules, today)).toMatchObject({ state: 'due_soon', orderBy: '2026-12-16' });
    expect(timingFor('2026-12-26', rules, today)).toMatchObject({ state: 'due', orderBy: '2026-12-12' });
    expect(timingFor('2026-12-20', rules, today)).toMatchObject({ state: 'courier', courierBy: '2026-12-16', recheckOn: '2026-12-18', courier: true });
    expect(timingFor('2026-12-14', rules, today)).toMatchObject({ state: 'late', courier: true });
  });
});

describe('PUR-020..027 shortages, requests and gates', () => {
  it('requires acceptance, recognizes recorded deposits and rechecks closure before preparation', async () => {
    const { asBen } = await people();
    const { core, list } = await job();
    const queue = async () => (await asBen.get('/api/purchasing/to-order')).body.jobs;
    const stage = (dtoolsStage: string) => db.update(coreProjects).set({ dtoolsStage }).where(eq(coreProjects.id, core.id));
    await stage('Proposal');
    expect(await queue()).toEqual([]);
    expect((await asBen.get('/api/purchasing/jobs')).body).toEqual([]);
    expect(await db.select().from(purchaseRequests)).toHaveLength(0);
    await stage('Prewire');
    expect((await queue())[0].depositCleared).toBe(false);
    await stage('Deposit Paid');
    const [paid] = await queue();
    expect(paid).toMatchObject({ accepted: true, depositCleared: true, blocked: [] });
    await stage('Completed');
    expect(await queue()).toEqual([]);
    expect((await asBen.get('/api/purchasing/to-order/' + list.id)).status).toBe(404);
    expect((await asBen.post('/api/purchasing/orders/prepare').send({ requestIds: [paid.requests[0].id] })).status).toBe(409);
    await stage('Accepted');
    expect((await queue())[0].depositCleared).toBe(false);
    await db.insert(jobLifecycle).values({ jobId: core.id, stageConfirmations: {
      deposit_cleared: { at: new Date().toISOString(), byName: 'Invoicing', byId: null },
    } });
    expect((await queue())[0].blocked).toEqual([]);
    await db.update(coreProjects).set({ completedAt: new Date() }).where(eq(coreProjects.id, core.id));
    expect(await queue()).toEqual([]);
  });

  it('removes installed items and extra parts allowances even from previously synced requests', async () => {
    const { asBen } = await people();
    const { list, lines } = await job();
    await asBen.get('/api/purchasing/to-order');
    await db.update(P.items).set({ installed: 'Yes' }).where(eq(P.items.id, lines.switch.id));
    await db.update(P.items).set({ itemName: 'Extra Parts & Materials' }).where(eq(P.items.id, lines.ap.id));
    await db.insert(P.items).values({ projectId: list.id, itemName: 'Extra  parts AND materials', qtyRequired: 1 });
    const [block] = (await asBen.get('/api/purchasing/to-order')).body.jobs;
    expect(block.requests.map((r: { itemName: string }) => r.itemName).sort()).toEqual(['Sanus VLT7', 'Wire ties']);
    expect((await asBen.post('/api/purchasing/requests').send({ itemName: 'Extra Parts & Materials', quantity: 1 })).status).toBe(400);
  });

  it('computes shortages: required − ordered − locker − on order − free stock; skips covered, client-supplied and inventory-only lines', async () => {
    const { asMike } = await people();
    const j = await job();
    await stock('Sanus VLT7', 1);
    const res = await asMike.get('/api/purchasing/to-order');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const block = res.body.jobs.find((x: { projectId: string }) => x.projectId === j.list.id);
    const byName = Object.fromEntries(block.requests.map((r: { itemName: string; quantity: number; vendor: string }) => [r.itemName, r]));
    expect(byName['Araknis 310 Switch']).toMatchObject({ quantity: 2, vendor: 'Snap One Partner Store', source: 'shortage' });
    expect(byName['UniFi U7 Pro']).toMatchObject({ quantity: 2, vendor: 'Tri-State' });
    expect(byName['Sanus VLT7']).toMatchObject({ quantity: 1, vendor: 'Amazon Business', freeStock: 1 });
    expect(byName['Wire ties']).toMatchObject({ quantity: 4, vendor: 'Home Depot' });
    expect(Object.keys(byName).sort()).toEqual(['Araknis 310 Switch', 'Sanus VLT7', 'UniFi U7 Pro', 'Wire ties']);
    expect(block.fromInventory.map((f: { itemName: string }) => f.itemName)).toContain('Elite Core Panel');
    expect(block.timing.state).toBe('due_soon');
    // Opening it again changes nothing (no duplicates).
    const again = await asMike.get('/api/purchasing/to-order');
    expect(again.body.jobs[0].requests).toHaveLength(4);
    expect(await db.select().from(purchaseRequests)).toHaveLength(4);
    // D-39: Mike sees sundry prices, not the cost of quoted equipment.
    expect(byName['Wire ties'].unitCostCents).toBe(500);
    expect(byName['Araknis 310 Switch']).toMatchObject({ unitCostCents: null, priceHidden: true });
  });

  it('blocks the job lines until the deposit cleared (admin only; D-51: no D-Tools reconcile step); then the rules approve the order by themselves', async () => {
    const { asBen, asMike } = await people();
    const j = await job({ reconciled: false });
    const block = (await asMike.get('/api/purchasing/to-order')).body.jobs[0];
    expect(block.blocked).toEqual(['Deposit not cleared yet']); // an unreconciled D-Tools report no longer blocks (D-51)
    const switchReq = block.requests.find((r: { itemName: string }) => r.itemName === 'Araknis 310 Switch');
    const blocked = await asMike.post('/api/purchasing/orders/prepare').send({ requestIds: [switchReq.id] });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('job_blocked');

    // Mike can't say the client paid (D-39: no payment details); Ben can.
    expect((await asMike.post(`/api/purchasing/jobs/${j.list.id}/flags`).send({ depositCleared: true })).status).toBe(403);
    expect((await asBen.post(`/api/purchasing/jobs/${j.list.id}/flags`).send({ depositCleared: true })).status).toBe(200);
    expect(await isDepositCleared(db, { coreProjectId: j.core.id })).toBe(true);

    const ok = await asMike.post('/api/purchasing/orders/prepare').send({ requestIds: [switchReq.id] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const order = ok.body.orders[0];
    expect(order).toMatchObject({ status: 'approved', vendor: 'Snap One Partner Store', vendorFallbacks: ['SnapAV.com'], poName: 'Emil Smith', shipToLabel: 'NextFab', approvedAuto: true });
    expect(order.paymentNote).toMatch(/Net 30/);
    expect(order.approvedTotalCents).toBeNull(); // Mike doesn't see equipment totals
    const asAdmin = (await asBen.get(`/api/purchasing/orders/${order.id}`)).body;
    expect(asAdmin.approvedTotalCents).toBe(60_000);
    expect(asAdmin.lines[0]).toMatchObject({ itemName: 'Araknis 310 Switch', quantity: 2, unitCostCents: 30_000, quoted: true });
    // The request is on the order, so the shortage is not asked for twice.
    expect((await asMike.get('/api/purchasing/to-order')).body.jobs[0].requests.map((r: { itemName: string }) => r.itemName)).not.toContain('Araknis 310 Switch');
    // The job summary counts it.
    expect((await getJobSummary(db, j.core.id))!.counts.orders).toBe(1);
  });

  it('applies the unquoted-parts rules: Mike and Ben have no limit (D-41); a bot over $100 waits for Ben; named items under $500 pass with a notice', async () => {
    const { asBen, asMike, ben } = await people();
    const mikeReq = (await asMike.post('/api/purchasing/requests').send({ itemName: 'Rack shelf', quantity: 2, unitCost: 240, vendor: 'B&H' })).body;
    const r1 = await asMike.post('/api/purchasing/orders/prepare').send({ requestIds: [mikeReq.id] });
    expect(r1.body.orders[0]).toMatchObject({ status: 'approved', poName: 'Business Expenses', approvedTotalCents: 48_000 });

    const bot = await createPurchaseRequest(db, { itemName: 'Cable tester', quantity: 1, unitCostCents: 15_000, vendor: 'Amazon', requestedBy: { name: 'GrokBot', role: 'bot' } });
    const r2 = await asMike.post('/api/purchasing/orders/prepare').send({ requestIds: [bot.id] });
    const waiting = r2.body.orders[0];
    expect(waiting.status).toBe('needs_approval');
    expect(waiting.approvalReasons.join(' ')).toMatch(/over \$100/);
    const notes = await db.select().from(notifications).where(eq(notifications.userId, ben.id));
    expect(notes.some((n) => n.kind === 'purchase_approval')).toBe(true);
    // Only Ben (an admin, signed in) answers.
    expect((await asMike.post(`/api/purchasing/orders/${waiting.id}/approve`).send({})).status).toBe(403);
    const approved = await asBen.post(`/api/purchasing/orders/${waiting.id}/approve`).send({ note: 'Fine' });
    expect(approved.body).toMatchObject({ status: 'approved', approvedByName: 'Ben Admin', approvedAuto: false });

    const named = await createPurchaseRequest(db, { itemName: 'Keystone jacks', partNumber: 'KJ-6', quantity: 10, unitCostCents: 3_000, vendor: 'Amazon', requestedBy: { name: 'GrokBot', role: 'bot' } });
    const r3 = await asMike.post('/api/purchasing/orders/prepare').send({ requestIds: [named.id] });
    expect(r3.body.orders[0]).toMatchObject({ status: 'approved', approvalNotice: true });

    const unknown = await createPurchaseRequest(db, { itemName: 'Mystery bracket', quantity: 1, vendor: 'Amazon', requestedBy: { name: 'GrokBot', role: 'bot' } });
    const r4 = await asMike.post('/api/purchasing/orders/prepare').send({ requestIds: [unknown.id] });
    expect(r4.body.orders[0].status).toBe('needs_approval');
    const declined = await asBen.post(`/api/purchasing/orders/${r4.body.orders[0].id}/decline`).send({});
    expect(declined.body.status).toBe('declined');
    // Declined: the item is back on the list.
    const [back] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, unknown.id));
    expect(back!.status).toBe('open');
  });

  it('technicians have no purchasing: they flag a line "needed" and Mike takes it on', async () => {
    const { asJules, asMike, asBen, jules } = await people();
    const j = await job();
    expect((await asJules.get('/api/purchasing/to-order')).status).toBe(403);
    expect((await asJules.get('/api/purchasing/orders')).status).toBe(403);
    expect((await asJules.post('/api/purchasing/requests').send({ itemName: 'x', quantity: 1 })).status).toBe(403);
    const flag = await asJules.post('/api/purchasing/needed').send({ projectItemId: j.lines.locker.id, quantity: 1, note: 'Cable damaged' });
    expect(flag.status).toBe(201);
    expect(JSON.stringify(flag.body)).not.toMatch(/cost|price|cents/i);
    const [req] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.projectItemId, j.lines.locker.id));
    expect(req).toMatchObject({ status: 'flagged', source: 'technician', requestedByRole: 'technician', requestedById: jules.id });
    // Flagging again does not add a second one.
    expect((await asJules.post('/api/purchasing/needed').send({ projectItemId: j.lines.locker.id })).body.already).toBe(true);
    const converted = await asMike.post(`/api/purchasing/requests/${req!.id}/convert`);
    expect(converted.body).toMatchObject({ status: 'open', requestedByName: 'Mike Manager' });
    // A role with view-only Projects cannot flag.
    await createUser({ email: 'va@example.com', role: 'virtual_assistant', name: 'Val' });
    expect((await (await loggedIn('va@example.com')).post('/api/purchasing/needed').send({ projectItemId: j.lines.switch.id })).status).toBe(403);
    expect((await asBen.get('/api/purchasing/to-order')).status).toBe(200);
  });
});

describe('PUR-050..062 GrokBot connector: claim, report, mismatch detection', () => {
  async function approvedOrder() {
    const ctx = await people();
    const j = await job();
    await ctx.asBen.post(`/api/purchasing/jobs/${j.list.id}/flags`).send({ depositCleared: true });
    const block = (await ctx.asMike.get('/api/purchasing/to-order')).body.jobs[0];
    const req = block.requests.find((r: { itemName: string }) => r.itemName === 'Araknis 310 Switch');
    const order = (await ctx.asMike.post('/api/purchasing/orders/prepare').send({ requestIds: [req.id] })).body.orders[0];
    expect(order.status).toBe('approved');
    const grok = await token(ctx.asBen, ctx.ben.id, ['purchasing:read', 'purchasing:write']);
    return { ...ctx, j, order, grok };
  }

  it('lists, claims, refuses a second bot, and needs proof', async () => {
    const { asBen, ben, order, grok } = await approvedOrder();
    const ready = await mcp(grok, 'purchasing_orders_ready');
    expect(ready.isError, ready.text).toBe(false);
    expect(ready.json.orders).toHaveLength(1);
    expect(ready.json.orders[0]).toMatchObject({ orderId: order.id, vendor: 'Snap One Partner Store', poName: 'Emil Smith', shipTo: { label: 'NextFab' } });
    expect(ready.json.orders[0].lines[0]).toMatchObject({ partNumber: 'AN-310-SW-R-24', quantity: 2, expectedUnitPrice: 300 });
    expect(ready.json.rules.join(' ')).toMatch(/Never substitute/);
    expect(ready.json.rules.join(' ')).toContain('confirmedNotSubmitted=true');

    const claimed = await mcp(grok, 'purchasing_order_claim', { orderId: order.id });
    expect(claimed.json.status).toBe('claimed');
    const other = await token(asBen, ben.id, ['purchasing:read', 'purchasing:write'], 'Second bot');
    const second = await mcp(other, 'purchasing_order_claim', { orderId: order.id });
    expect(second.isError).toBe(true);
    expect(second.text).toMatch(/Already claimed/);
    expect((await mcp(other, 'purchasing_order_report_failed', { orderId: order.id, reason: 'nope' })).text).toMatch(/Another bot holds/);

    const noProof = await mcp(grok, 'purchasing_order_report_placed', { orderId: order.id, vendorOrderNumber: 'SO-1', total: 600, shipMethod: 'Ground', lines: [{ name: 'Araknis 310 Switch', partNumber: 'AN-310-SW-R-24', quantity: 2 }] });
    expect(noProof.isError).toBe(true);
    expect(noProof.text).toMatch(/Proof is required/);
  });

  it('a clean report places the order and moves the job lines to Ordered (never Staged/Installed)', async () => {
    const { asMike, order, grok, j } = await approvedOrder();
    await mcp(grok, 'purchasing_order_claim', { orderId: order.id });
    const placed = await mcp(grok, 'purchasing_order_report_placed', {
      orderId: order.id, vendorOrderNumber: 'SO-1319496', total: 600, shipMethod: 'FedEx Ground', confirmationText: 'Order SO-1319496 received. Total $600.00',
      lines: [{ name: 'Araknis 310 Switch', partNumber: 'AN-310-SW-R-24', quantity: 2, unitPrice: 300 }],
    });
    expect(placed.isError, placed.text).toBe(false);
    expect(placed.json).toMatchObject({ status: 'placed', differences: [] });
    const [line] = await db.select().from(P.items).where(eq(P.items.id, j.lines.switch.id));
    expect(line).toMatchObject({ qtyOrdered: 2, lastUpdatedStatus1: 'Ordered', vendor: 'Snap One Partner Store', invoicePoNumber: 'SO-1319496', inBinReady: 'No', installed: 'No', qtyStaged: null, qtyInstalled: null });
    const log = await db.select().from(P.itemActivityLog).where(eq(P.itemActivityLog.itemId, j.lines.switch.id));
    expect(log.map((l) => l.fieldName)).toEqual(expect.arrayContaining(['qtyOrdered', 'lastUpdatedStatus1']));
    const detail = (await asMike.get(`/api/purchasing/orders/${order.id}`)).body;
    expect(detail).toMatchObject({ status: 'placed', vendorOrderNumber: 'SO-1319496', mismatchStatus: 'none' });
    expect(detail.events.map((e: { kind: string }) => e.kind)).toEqual(expect.arrayContaining(['prepared', 'approved', 'claimed', 'placed']));
    // Placed orders can't be claimed again.
    expect((await mcp(grok, 'purchasing_order_claim', { orderId: order.id })).text).toMatch(/can't be claimed/);
    // The shortage is gone.
    expect((await asMike.get('/api/purchasing/to-order')).body.jobs[0].requests.map((r: { itemName: string }) => r.itemName)).not.toContain('Araknis 310 Switch');
  });

  it('flags extra lines, quantities, substitutions, ship method and totals over the tolerance', async () => {
    const { asBen, asMike, order, grok, ben } = await approvedOrder();
    await mcp(grok, 'purchasing_order_claim', { orderId: order.id });
    const placed = await mcp(grok, 'purchasing_order_report_placed', {
      orderId: order.id, vendorOrderNumber: 'SO-2', total: 720, shipMethod: 'FedEx Overnight', confirmationUrl: 'https://example.com/order/SO-2',
      lines: [
        { name: 'Araknis 310 Switch', partNumber: 'AN-310-SW-R-24', quantity: 3, unitPrice: 300 },
        { name: 'Araknis 210 Switch', partNumber: 'AN-210', quantity: 1, substituteFor: 'Araknis 310 Switch' },
        { name: 'Patch cables 10-pack', quantity: 1, unitPrice: 20 },
      ],
    });
    expect(placed.isError, placed.text).toBe(false);
    const kinds = placed.json.differences.join(' | ');
    expect(kinds).toMatch(/Substitution/);
    expect(kinds).toMatch(/3 placed, 2 approved/);
    expect(kinds).toMatch(/Extra line/);
    expect(kinds).toMatch(/expedited shipping/);
    expect(kinds).toMatch(/over the approved \$600\.00/);
    const asAdmin = (await asBen.get(`/api/purchasing/orders/${order.id}`)).body;
    expect(asAdmin.mismatchStatus).toBe('open');
    // Mike sees that a price differs, not the amounts.
    const asPm = (await asMike.get(`/api/purchasing/orders/${order.id}`)).body;
    expect(JSON.stringify(asPm.mismatches)).not.toMatch(/\$720/);
    expect(asPm.mismatches.some((m: { message: string }) => /Ben sees the amounts/.test(m.message))).toBe(true);
    expect((await db.select().from(notifications).where(eq(notifications.userId, ben.id))).some((n) => n.kind === 'purchase_mismatch')).toBe(true);
    // Ben accepts the differences.
    expect((await asMike.post(`/api/purchasing/orders/${order.id}/resolve-differences`).send({})).status).toBe(403);
    expect((await asBen.post(`/api/purchasing/orders/${order.id}/resolve-differences`).send({ note: 'ok' })).body.mismatchStatus).toBe('accepted');
  });

  it('compareReport is exact when the cart matches', () => {
    const lines = [{ id: 'a', itemName: 'Sonos Amp', partNumber: 'AMPG1US1BLK', quantity: 1, unitCostCents: 45_000 }];
    expect(compareReport({ courier: false, approvedTotalCents: 45_000 }, lines, { lines: [{ name: 'Sonos Amp', partNumber: 'ampg1us1blk', quantity: 1, unitPriceCents: 45_000 }], shipMethod: 'UPS Ground', totalCents: 46_000 }, 3).mismatches).toEqual([]);
    expect(compareReport({ courier: true, approvedTotalCents: 45_000 }, lines, { lines: [{ name: 'Sonos Amp', quantity: 1 }], shipMethod: 'FedEx Ground', totalCents: 45_000 }, 3).mismatches[0]!.kind).toBe('ship_method');
    expect(compareReport({ courier: true, approvedTotalCents: 45_000 }, lines, { lines: [{ name: 'Sonos Amp', quantity: 1 }], shipMethod: 'Will Call pickup', totalCents: 45_000 }, 3).mismatches).toEqual([]);
    expect(compareReport({ courier: false, approvedTotalCents: 45_000 }, lines, { lines: [], shipMethod: 'Ground', totalCents: 45_000 }, 3).mismatches[0]!.kind).toBe('missing_line');
  });

  it('a change before placing sends the order back to Ben; a failure is recorded and can be retried', async () => {
    const { asMike, order, grok } = await approvedOrder();
    await mcp(grok, 'purchasing_order_claim', { orderId: order.id });
    const changed = await mcp(grok, 'purchasing_order_report_changed', { orderId: order.id, changes: [{ kind: 'backordered', item: 'Araknis 310 Switch', detail: 'Backordered 3 weeks' }] });
    expect(changed.json.status).toBe('needs_approval');
    const detail = (await asMike.get(`/api/purchasing/orders/${order.id}`)).body;
    expect(detail.approvalReasons.join(' ')).toMatch(/GrokBot: Backordered \(Araknis 310 Switch\): Backordered 3 weeks/);
    expect(detail.claimedByName).toBeNull();
    // Not ready for bots until Ben says yes.
    expect((await mcp(grok, 'purchasing_orders_ready')).json.orders).toHaveLength(0);

    await db.update(purchaseOrders).set({ status: 'approved' }).where(eq(purchaseOrders.id, order.id));
    await mcp(grok, 'purchasing_order_claim', { orderId: order.id });
    const failed = await mcp(grok, 'purchasing_order_report_failed', {
      orderId: order.id, reason: 'Partner Store login asked for a code', confirmedNotSubmitted: true,
    });
    expect(failed.json).toMatchObject({ status: 'failed', uncertain: false });
    const retried = await asMike.post(`/api/purchasing/orders/${order.id}/retry`);
    expect(retried.body.status).toBe('approved');
  });

  it.each([
    { reason: 'Missing supplier receipt' },
    { reason: 'Unexpected page', uncertain: false },
    { reason: 'Unexpected page', uncertain: true, confirmedNotSubmitted: true },
    { reason: 'Vendor timed out', confirmedNotSubmitted: true },
    { reason: 'Missing supplier receipt', confirmedNotSubmitted: true },
  ])('holds a failed checkout pending verification for %j', async (report) => {
    const { asMike, order, grok } = await approvedOrder();
    const key = { orderId: order.id };
    await mcp(grok, 'purchasing_order_claim', key);
    const result = await mcp(grok, 'purchasing_order_report_failed', { ...key, ...report });
    expect(result.json).toMatchObject({ status: 'claimed', uncertain: true });
    const replay = await mcp(grok, 'purchasing_order_report_failed', {
      ...key, reason: 'New account login required', confirmedNotSubmitted: true,
    });
    expect(replay.json).toMatchObject({ status: 'claimed', uncertain: true });
    expect((await mcp(grok, 'purchasing_order_get', key)).json).toMatchObject({ checkoutHeld: true, uncertain: true });
    expect((await mcp(grok, 'purchasing_orders_ready')).json.orders).toHaveLength(0);
    expect((await mcp(grok, 'purchasing_order_claim', key)).isError).toBe(true);
    await asMike.post(`/api/purchasing/orders/${order.id}/retry`).send({}).expect(409);
    const [saved] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, order.id));
    expect(saved).toMatchObject({ uncertainReason: report.reason, placedAt: null, vendorOrderNumber: null });
  });

  it('checks the literal confirmation and preserves a late checkout hold through the tool mirror', async () => {
    const { asBen, order } = await approvedOrder();
    const key = { orderId: order.id };
    const failed = '/api/agent/tools/purchasing_order_report_failed';
    await asBen.post('/api/agent/tools/purchasing_order_claim').send(key).expect(200);
    const stopped = { ...key, reason: 'Login required before checkout' };
    await asBen.post(failed).send({ ...stopped, confirmedNotSubmitted: 'true' }).expect(400);
    await db.update(purchaseOrders).set({ claimExpiresAt: new Date(0) }).where(eq(purchaseOrders.id, order.id));
    const late = await asBen.post(failed).send({ ...stopped, confirmedNotSubmitted: true }).expect(200);
    expect(late.body.result).toMatchObject({ status: 'claimed', uncertain: true });
    await asBen.post(`/api/purchasing/orders/${order.id}/retry`).send({}).expect(409);
  });

  it('bot token scopes: no purchasing scope, no tools; a technician token never sees them; a PM token works', async () => {
    const { asBen, ben, mike, jules } = await people();
    const noScope = await token(asBen, ben.id, ['crm:read']);
    expect((await toolNames(noScope)).filter((n) => n.startsWith('purchasing_'))).toEqual([]);
    const techToken = await token(asBen, jules.id, ['purchasing:read', 'purchasing:write']);
    expect((await toolNames(techToken)).filter((n) => n.startsWith('purchasing_'))).toEqual([]);
    const readOnly = await token(asBen, mike.id, ['purchasing:read']);
    const names = await toolNames(readOnly);
    expect(names).toEqual(expect.arrayContaining(['purchasing_orders_ready', 'purchasing_order_get']));
    expect(names).not.toContain('purchasing_order_claim');
    const pm = await token(asBen, mike.id, ['purchasing:read', 'purchasing:write']);
    expect(await toolNames(pm)).toEqual(expect.arrayContaining(['purchasing_order_claim', 'purchasing_order_report_placed', 'purchasing_order_report_failed', 'purchasing_order_report_changed']));
    // A bot can't approve, even with an admin's token.
    const adminBot = await token(asBen, ben.id, ['purchasing:read', 'purchasing:write']);
    const res = await request(app).post('/api/purchasing/orders/00000000-0000-0000-0000-000000000000/approve').set('Authorization', `Bearer ${adminBot}`).send({});
    expect(res.status).toBe(403);
  });
});

describe('PUR-090..096 vendor emails', () => {
  const fixtures = readdirSync('tests/server/fixtures/purchasing-emails').filter((f) => f.endsWith('.json'));

  it.each(fixtures)('parses %s (best effort)', (file) => {
    const fx = JSON.parse(readFileSync(`tests/server/fixtures/purchasing-emails/${file}`, 'utf8'));
    const parsed = parseVendorEmail(fx.email);
    expect(parsed.vendor).toBe(fx.expect.vendor);
    expect(parsed.kind).toBe(fx.expect.kind);
    expect(parsed.orderNumbers).toEqual(expect.arrayContaining(fx.expect.orderNumbers));
    if ('totalCents' in fx.expect) expect(parsed.totalCents).toBe(fx.expect.totalCents);
    if ('tracking' in fx.expect) expect(parsed.tracking).toEqual(fx.expect.tracking);
    if ('poName' in fx.expect) expect(parsed.poName).toBe(fx.expect.poName);
  });

  it('the inbox endpoint is off without its secret, checks it, matches by order number, adds tracking to ProTrack, and keeps the rest for review', async () => {
    const { asBen, asMike, ben, mike } = await people();
    const j = await job();
    await asBen.post(`/api/purchasing/jobs/${j.list.id}/flags`).send({ depositCleared: true });
    const req = (await asMike.get('/api/purchasing/to-order')).body.jobs[0].requests.find((r: { itemName: string }) => r.itemName === 'Araknis 310 Switch');
    const order = (await asMike.post('/api/purchasing/orders/prepare').send({ requestIds: [req.id] })).body.orders[0];
    const grok = await token(asBen, ben.id, ['purchasing:read', 'purchasing:write']);
    await mcp(grok, 'purchasing_order_claim', { orderId: order.id });
    await mcp(grok, 'purchasing_order_report_placed', { orderId: order.id, vendorOrderNumber: 'SO-1319496', total: 600, shipMethod: 'Ground', confirmationText: 'ok', lines: [{ name: 'Araknis 310 Switch', partNumber: 'AN-310-SW-R-24', quantity: 2 }] });

    const email = { from: 'no-reply@snaponepartnerstore.com', subject: 'Your order SO-1319496 has shipped', text: 'Sales Order SO-1319496\nUPS Tracking Number: 1Z999AA10123456784\n' };
    expect((await request(app).post('/api/purchasing/inbound-email').send(email)).status).toBe(404);
    process.env.PURCHASING_INBOUND_EMAIL_SECRET = 'inbound-secret-0123456789abcdef';
    resetEnvCache();
    expect((await request(app).post('/api/purchasing/inbound-email').set('Authorization', 'Bearer wrong-secret-0123456789').send(email)).status).toBe(403);
    const ok = await request(app).post('/api/purchasing/inbound-email').set('Authorization', 'Bearer inbound-secret-0123456789abcdef').send(email);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body).toMatchObject({ status: 'matched', orderId: order.id, duplicate: false });
    // The same email forwarded twice is stored once.
    expect((await request(app).post('/api/purchasing/inbound-email').set('Authorization', 'Bearer inbound-secret-0123456789abcdef').send(email)).body.duplicate).toBe(true);

    const [shipment] = await db.select().from(purchaseShipments);
    expect(shipment).toMatchObject({ trackingNumber: '1Z999AA10123456784', carrier: 'ups', orderId: order.id, source: 'email' });
    const [pkg] = await db.select().from(packages).where(eq(packages.trackingNumber, '1Z999AA10123456784'));
    // ProTrack rules: item-only name, PO name in the PO field, ship-to as the delivery location, not processed.
    expect(pkg).toMatchObject({ name: '(2) Araknis 310 Switch', poNumber: 'Emil Smith', deliveryLocation: 'NextFab', status: 'pending' });
    expect(pkg!.processedLocation).toBeNull();
    const links = await db.select().from(P.packageItemLinks).where(eq(P.packageItemLinks.packageId, pkg!.id));
    expect(links.map((l) => l.projectItemId)).toEqual([j.lines.switch.id]);
    const detail = (await asMike.get(`/api/purchasing/orders/${order.id}`)).body;
    expect(detail.status).toBe('shipped');
    expect(detail.emails).toHaveLength(1);
    const [line] = await db.select().from(P.items).where(eq(P.items.id, j.lines.switch.id));
    expect(line!.lastUpdatedStatus1).toBe('In Transit');

    // An email with a different number and a higher total for the same PO/vendor flags it; unknown ones wait.
    const unmatched = await request(app).post('/api/purchasing/inbound-email').set('Authorization', 'Bearer inbound-secret-0123456789abcdef')
      .send({ From: 'orders@bhphotovideo.com', Subject: 'Order confirmation', TextBody: 'Order Number: 9988776655\nGrand Total: $50.00' });
    expect(unmatched.body.status).toBe('unmatched');
    const inbox = (await asMike.get('/api/purchasing/inbox')).body;
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0]).toMatchObject({ vendor: 'B&H', orderNumbers: ['9988776655'], totalCents: null });
    const attached = await asMike.post(`/api/purchasing/inbox/${inbox.items[0].id}/attach`).send({ orderId: order.id });
    expect(attached.body.status).toBe('matched');
    const flagged = (await asBen.get(`/api/purchasing/orders/${order.id}`)).body;
    expect(flagged.mismatches.map((m: { kind: string }) => m.kind)).toContain('order_number');
    expect((await db.select().from(vendorEmails)).length).toBe(2);
    void mike;
  });
});

describe('PUR-080..087 tracking (fake provider) and PUR-100 install-date moves', () => {
  it('creates trackers only with the key and OUTBOUND_ENABLED, follows the signed webhook, never processes the package, and posts problems to Slack (held)', async () => {
    const { asBen, asMike, ben } = await people();
    const j = await job();
    await asBen.post(`/api/purchasing/jobs/${j.list.id}/flags`).send({ depositCleared: true });
    const created: string[] = [];
    setTrackingProvider({ name: 'Fake', configured: () => !!process.env.EASYPOST_API_KEY, async createTracker(n) { created.push(n); return { providerId: `trk_${n}`, status: 'pre_transit' }; } });
    const req = (await asMike.get('/api/purchasing/to-order')).body.jobs[0].requests.find((r: { itemName: string }) => r.itemName === 'UniFi U7 Pro');
    const order = (await asMike.post('/api/purchasing/orders/prepare').send({ requestIds: [req.id] })).body.orders[0];
    const grok = await token(asBen, ben.id, ['purchasing:read', 'purchasing:write']);
    await mcp(grok, 'purchasing_order_claim', { orderId: order.id });
    // Key set but sending off: no tracker.
    process.env.EASYPOST_API_KEY = 'ez-test-not-a-key';
    process.env.EASYPOST_WEBHOOK_SECRET = 'webhook-secret-0123456789';
    resetEnvCache();
    await mcp(grok, 'purchasing_order_report_placed', {
      orderId: order.id, vendorOrderNumber: 'W126208', total: 378, shipMethod: 'UPS Ground', confirmationText: 'ok',
      lines: [{ name: 'UniFi U7 Pro', partNumber: 'U7-PRO', quantity: 2 }], tracking: [{ number: '1Z999AA10123456700' }],
    });
    expect(created).toEqual([]);
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    await asMike.post(`/api/purchasing/orders/${order.id}/tracking`).send({ trackingNumber: '9400111899223197428490' });
    expect(created).toEqual(['9400111899223197428490']);

    const event = (code: string, status: string) => ({ description: 'tracker.updated', result: { object: 'Tracker', id: `trk_${code}`, tracking_code: code, status, tracking_details: [{ message: status === 'failure' ? 'Address problem' : 'Moving' }] } });
    const send = (body: unknown, sig?: string) => {
      const raw = JSON.stringify(body);
      const r = request(app).post('/api/purchasing/tracking-webhook').set('Content-Type', 'application/json');
      return r.set('X-Hmac-Signature', sig ?? `hmac-sha256-hex=${createHmac('sha256', 'webhook-secret-0123456789').update(raw).digest('hex')}`).send(raw);
    };
    expect((await send(event('1Z999AA10123456700', 'in_transit'), 'hmac-sha256-hex=bad')).status).toBe(403);
    expect((await send(event('1Z999AA10123456700', 'in_transit'))).body).toMatchObject({ ok: true, matched: true });
    let [pkg] = await db.select().from(packages).where(eq(packages.trackingNumber, '1Z999AA10123456700'));
    expect(pkg!.status).toBe('in_transit');
    expect((await send(event('1Z999AA10123456700', 'delivered'))).body.matched).toBe(true);
    [pkg] = await db.select().from(packages).where(eq(packages.trackingNumber, '1Z999AA10123456700'));
    expect(pkg).toMatchObject({ status: 'delivered', processedLocation: null });
    // A person processed it in ProTrack: tracking never moves it again.
    await db.update(packages).set({ status: 'processed' }).where(eq(packages.id, pkg!.id));
    await send(event('1Z999AA10123456700', 'failure'));
    [pkg] = await db.select().from(packages).where(eq(packages.trackingNumber, '1Z999AA10123456700'));
    expect(pkg!.status).toBe('processed');
    const problems = await db.select().from(notifications).where(eq(notifications.kind, 'package_problem'));
    expect(problems.length).toBeGreaterThan(0);
    // The URL-secret form works too; an unknown number is ignored.
    expect((await request(app).post('/api/purchasing/tracking-webhook/webhook-secret-0123456789').send(event('1ZUNKNOWN0000000000', 'in_transit'))).body.matched).toBe(false);

    // Received at NextFab by a person: line → NextFab ("Staples" stored), never staged or installed.
    const detail = (await asMike.get(`/api/purchasing/orders/${order.id}`)).body;
    const lineId = detail.lines[0].id;
    expect((await request(app).post(`/api/purchasing/orders/${order.id}/receive`).set('Authorization', `Bearer ${grok}`).send({ lines: [{ lineId, quantity: 2 }] })).status).toBe(403);
    const received = await asMike.post(`/api/purchasing/orders/${order.id}/receive`).send({ lines: [{ lineId, quantity: 2 }] });
    expect(received.body.status).toBe('received');
    const [line] = await db.select().from(P.items).where(eq(P.items.id, j.lines.ap.id));
    expect(line).toMatchObject({ lastUpdatedStatus1: 'Staples', qtyOrdered: 3, inBinReady: 'No', installed: 'No', qtyStaged: null });
  });

  it('flags open orders when the install date moves, once, with a notification', async () => {
    const { asBen, asMike, mike } = await people();
    const j = await job();
    await asBen.post(`/api/purchasing/jobs/${j.list.id}/flags`).send({ depositCleared: true });
    const req = (await asMike.get('/api/purchasing/to-order')).body.jobs[0].requests.find((r: { itemName: string }) => r.itemName === 'Wire ties');
    const order = (await asMike.post('/api/purchasing/orders/prepare').send({ requestIds: [req.id] })).body.orders[0];
    expect((await checkInstallDateMoves(db)).moved).toBe(0);
    await db.update(P.projects).set({ projectDate: addDays(j.install, 7) }).where(eq(P.projects.id, j.list.id));
    expect(await checkInstallDateMoves(db)).toMatchObject({ moved: 1, flaggedOrders: 1 });
    expect(await checkInstallDateMoves(db)).toMatchObject({ moved: 0 });
    const detail = (await asMike.get(`/api/purchasing/orders/${order.id}`)).body;
    expect(detail.dateMovedNote).toMatch(/Install date moved/);
    expect((await db.select().from(notifications).where(eq(notifications.userId, mike.id))).some((n) => n.kind === 'install_date_moved')).toBe(true);
    expect((await asMike.get('/api/purchasing/orders?flag=date_moved')).body.items).toHaveLength(1);
    await asMike.post(`/api/purchasing/orders/${order.id}/date-checked`);
    expect((await asMike.get('/api/purchasing/orders?flag=date_moved')).body.items).toHaveLength(0);
    const today = (await asMike.get('/api/purchasing/today')).body;
    expect(today.all.map((c: { key: string }) => c.key)).not.toContain('needs_approval');
  });
});

describe('PUR-110..114 payment run proposal and returns', () => {
  it('proposes everything due through the 15th of next month, credits first, stopping above $25,000, and pays nothing', async () => {
    expect(nextRunDate('2026-12-12')).toBe('2026-12-16');
    expect(nextRunDate('2026-12-17')).toBe('2027-01-16');
    expect(currentRunDate('2027-01-12')).toBe('2026-12-16');
    expect(currentRunDate('2027-01-16')).toBe('2027-01-16');
    const built = buildRunLines([
      { id: 'snapav', status: 'ok', fetchedAt: new Date().toISOString(), data: { balanceDueCents: 3_500_000, creditLimitCents: null, availableCreditCents: null, paymentMethods: [], creditMemos: [{ memoNumber: 'CM-1', originalCents: 50_000, remainingCents: 50_000 }], invoices: [
        { invoiceNumber: 'A1', issueDate: null, dueDate: '2026-12-20', amountCents: 2_000_000, balanceCents: 2_000_000, reference: null },
        { invoiceNumber: 'A2', issueDate: null, dueDate: '2027-01-10', amountCents: 1_000_000, balanceCents: 1_000_000, reference: null },
        { invoiceNumber: 'A3', issueDate: null, dueDate: '2027-02-01', amountCents: 500_000, balanceCents: 500_000, reference: null },
      ] } },
    ], '2027-01-15');
    expect(built.lines.map((l) => l.reference)).toEqual(['CM-1', 'A1', 'A2']);
    expect(built).toMatchObject({ creditsCents: 50_000, invoicesCents: 3_000_000, totalCents: 2_950_000, overStop: true });
    expect(built.lines.find((l) => l.reference === 'A2')!.held).toBe(true);
    expect(built.lines.find((l) => l.reference === 'A1')!.held).toBe(true);

    const { asBen, asMike } = await people();
    await db.insert(balanceSites).values({ id: 'origin', lastStatus: 'ok', data: { balanceDueCents: 12_345, creditLimitCents: null, availableCreditCents: null, paymentMethods: [], creditMemos: [], invoices: [
      { invoiceNumber: 'O-1', issueDate: null, dueDate: todayLocal(), amountCents: 12_345, balanceCents: 12_345, reference: 'Smith' },
    ] }, fetchedAt: new Date() });
    expect((await asMike.get('/api/purchasing/payment-runs')).status).toBe(403);
    const run = await asBen.post('/api/purchasing/payment-runs/propose');
    expect(run.status).toBe(201);
    expect(run.body).toMatchObject({ totalCents: 12_345, status: 'proposed', overStop: false });
    expect(run.body.warnings).toEqual([expect.stringContaining('Snap AV:')]);
    expect(run.body.lines[0].held).toBe(false);
    const approved = await asBen.post(`/api/purchasing/payment-runs/${run.body.id}/approve`);
    expect(approved.body).toMatchObject({ status: 'approved', decidedByName: 'Ben Admin' });
    expect((await asBen.post(`/api/purchasing/payment-runs/${run.body.id}/approve`)).status).toBe(409);
  });

  it('keeps a single scheduled proposal and approval even when two jobs overlap or a job retries', async () => {
    const { asBen } = await people();
    const schedule = () => proposePaymentRun(db, { kind: 'system', name: 'Payment run check' }, '2027-01-16');
    const [a, b] = await Promise.all([schedule(), schedule()]);
    expect(a.id).toBe(b.id);
    expect(a.throughDate).toBe('2027-02-15');
    await asBen.post(`/api/purchasing/payment-runs/${a.id}/approve`).expect(200);
    expect(await schedule()).toMatchObject({ id: a.id, status: 'approved' });
    expect(await db.select().from(paymentRuns)).toHaveLength(1);
    expect(await db.select().from(balancePayments)).toHaveLength(0);
  });

  it('allows catch-up for last month without including a separate payment or advancing the due date cutoff', async () => {
    await people();
    const actor = { name: 'Ben', kind: 'person' as const };
    const data = { balanceDueCents: 5_000, invoices: [
      { invoiceNumber: '1', dueDate: '2027-01-15', balanceCents: 3_000 },
      { invoiceNumber: '2', dueDate: '2027-01-16', balanceCents: 2_000 },
    ], creditMemos: [], paymentMethods: [] };
    await db.insert(balanceSites).values(['snapav', 'snapone', 'origin'].map((id) => ({ id, lastStatus: 'ok', data, fetchedAt: new Date() })));
    const row = await proposePaymentRun(db, actor, '2027-01-04', '2026-12-16', ['origin']);
    expect(row).toMatchObject({ runDate: '2026-12-16', throughDate: '2027-01-15', totalCents: 3_000, warnings: [expect.stringContaining('Origin Acoustics: Excluded')] });
    expect(row.lines).toEqual([expect.objectContaining({ siteId: 'snapav', reference: '1', held: false })]);
    await expect(proposePaymentRun(db, actor, '2027-01-04', '2026-11-16')).rejects.toThrow('16th');
    await expect(proposePaymentRun(db, actor, '2027-01-04', undefined, ['snapav', 'origin'])).rejects.toThrow('Include');
    expect(await db.select().from(balancePayments)).toHaveLength(0);
  });

  it('allows an admin to review just Snap AV for the current cycle and rejects Partner Store', async () => {
    const { asBen } = await people();
    const url = '/api/purchasing/payment-runs/propose';
    await asBen.post(url).send({ cycle: 'current', vendor: 'snapone' }).expect(400);
    const { body } = await asBen.post(url).send({ cycle: 'current', vendor: 'snapav' }).expect(201);
    expect(body.runDate).toBe(currentRunDate());
    expect(body.warnings).toContainEqual(expect.stringContaining('Origin Acoustics: Excluded'));
    expect(await db.select().from(balancePayments)).toHaveLength(0);
  });

  it('tracks returns with their window, label and refund check; refund amounts are admin only', async () => {
    const { asBen, asMike } = await people();
    const created = await asMike.post('/api/purchasing/returns').send({ itemName: 'Extra UniFi router', vendor: 'B&H', reason: 'Extra replacement arrived', windowEndsOn: addDays(todayLocal(), 10), method: 'ship_back' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await asMike.post('/api/purchasing/returns').send({ itemName: 'x', refundExpected: 10 })).status).toBe(403);
    const id = created.body.id;
    expect((await asMike.patch(`/api/purchasing/returns/${id}`).send({ status: 'sent', rmaNumber: 'RMA-77', labelNote: 'Label in email' })).body).toMatchObject({ status: 'sent', rmaNumber: 'RMA-77' });
    expect((await asBen.patch(`/api/purchasing/returns/${id}`).send({ refundReceived: 129.99, refundChecked: true, status: 'refunded' })).body).toMatchObject({ refundReceivedCents: 12_999, status: 'refunded', refundCheckedByName: 'Ben Admin' });
    const pmView = (await asMike.get('/api/purchasing/returns?all=1')).body.items[0];
    expect(pmView).toMatchObject({ refundReceivedCents: null, refundHidden: true, refundCheckedByName: 'Ben Admin' });
  });
});
