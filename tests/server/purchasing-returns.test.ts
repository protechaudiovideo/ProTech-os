// Request a return (Ben, Dec 13; docs/features/purchasing.md PUR-130..PUR-147, protrack.md TRK-118..TRK-122): search
// what we ordered, request a return with a duplicate guard, the GrokBot push (held unless switched on and
// OUTBOUND_ENABLED, once per request), Remy's tools (claim lock, label by base64 or by URL with a fake fetch, failed,
// update), the late-label notice, permissions and admin-only refund amounts, and ProTrack's Returns section (return
// packages are outside the receiving feed; a delivered return updates the purchase return).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { and, eq } from 'drizzle-orm';
import { automationFirings, files, notifications, purchaseOrderLines, purchaseOrders, purchaseReturns } from '@shared/schema';
import * as P from '@shared/schema/projects';
import * as PT from '@shared/schema/protrack';
import { resetEnvCache } from '../../server/env';
import { resetProtrackApp } from '../../server/protrack';
import { storage } from '../../server/protrack/storage';
import { setRuleSwitch } from '../../server/automations/store';
import { sendQueuedReturnPushes } from '../../server/automations/grokbot-returns';
import { checkWaitingReturns, setLabelFetch } from '../../server/purchasing/returns';
import { listJobs } from '../../server/platform/jobs';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

type Agent = Awaited<ReturnType<typeof loggedIn>>;

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let webhook: Server;
let webhookUrl = '';
let captures: Array<Record<string, unknown>> = [];

beforeAll(async () => {
  webhook = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    captures.push(JSON.parse(body));
    res.writeHead(200).end();
  }).listen(0, '127.0.0.1');
  await once(webhook, 'listening');
  const address = webhook.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed');
  webhookUrl = `http://127.0.0.1:${address.port}/grok`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => webhook.close((err) => (err ? reject(err) : resolve())));
});
beforeEach(async () => {
  await resetDb();
  resetProtrackApp();
  captures = [];
});
afterEach(() => {
  for (const k of ['OUTBOUND_ENABLED', 'GROK_WEBHOOK_URL', 'GROK_WEBHOOK_KEY']) delete process.env[k];
  resetEnvCache();
  setLabelFetch(null);
});

async function people() {
  const ben = await createUser({ email: 'ben@example.com', role: 'admin', name: 'Ben Admin' });
  const mike = await createUser({ email: 'mike@example.com', role: 'project_manager', name: 'Mike Manager' });
  const jules = await createUser({ email: 'jules@example.com', role: 'technician', name: 'Jules Tech' });
  return { ben, mike, jules, asBen: await loggedIn('ben@example.com'), asMike: await loggedIn('mike@example.com'), asJules: await loggedIn('jules@example.com') };
}

async function token(asBen: Agent, userId: string, name = 'Remy') {
  const res = await asBen.post('/api/admin/tokens').send({ name, userId, scopes: ['purchasing:read', 'purchasing:write'] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.token as string;
}

async function tool(t: string, name: string, args: Record<string, unknown> = {}) {
  const res = await request(app).post(`/api/agent/tools/${name}`).set('Authorization', `Bearer ${t}`).send(args);
  const body = res.body as { result?: Record<string, any>; error?: string };
  return { status: res.status, body: { ...body, message: body.error } };
}

/** A placed Snap One order for the Smith job (8 days ago) with two lines, and an older B&H order. */
async function ordered() {
  const placedAt = new Date(Date.now() - 8 * 86_400_000);
  const [o] = await db.insert(purchaseOrders).values({
    vendor: 'Snap One Partner Store', poName: 'Emil Smith', shipToLabel: 'NextFab', status: 'placed', vendorOrderNumber: 'SO-1319496', placedAt,
    customerName: 'Emil Smith', jobName: 'Kitchen and theater', approvedTotalCents: 60_000,
  }).returning();
  const [sw, ap] = await db.insert(purchaseOrderLines).values([
    { orderId: o!.id, itemName: 'Araknis 310 Switch', partNumber: 'AN-310-SW-R-24', quantity: 2, placedQuantity: 2, unitCostCents: 30_000 },
    { orderId: o!.id, itemName: 'UniFi U7 Pro', partNumber: 'U7-PRO', quantity: 3, unitCostCents: 18_900 },
  ]).returning();
  const [old] = await db.insert(purchaseOrders).values({
    vendor: 'B&H', poName: 'Business Expenses', shipToLabel: 'NextFab', status: 'received', vendorOrderNumber: 'BH-77', placedAt: new Date(Date.now() - 40 * 86_400_000),
  }).returning();
  const [oldLine] = await db.insert(purchaseOrderLines).values({ orderId: old!.id, itemName: 'Araknis 110 Switch', quantity: 1, unitCostCents: 9_900 }).returning();
  // A prepared order (not placed) is not "what we ordered".
  const [prep] = await db.insert(purchaseOrders).values({ vendor: 'Amazon Business', poName: 'X', shipToLabel: 'NextFab', status: 'approved' }).returning();
  await db.insert(purchaseOrderLines).values({ orderId: prep!.id, itemName: 'Araknis 210 Switch', quantity: 1 });
  return { order: o!, sw: sw!, ap: ap!, old: old!, oldLine: oldLine! };
}

async function request_(a: Agent, body: Record<string, unknown>) {
  return a.post('/api/purchasing/returns/request').send(body);
}

const firings = async () => (await db.select().from(automationFirings).where(eq(automationFirings.rule, 'return_requested_grokbot'))).filter((f) => f.status !== 'switched');

describe('PUR-130..133 search what we ordered and request a return', () => {
  it('finds order lines, job lines with a PO and ProTrack packages by item name, newest first, without prices', async () => {
    const { asMike } = await people();
    const { sw, oldLine } = await ordered();
    const [list] = await db.insert(P.projects).values({ name: 'Jones materials', clientName: 'Jones' }).returning();
    const [item] = await db.insert(P.items).values({ projectId: list!.id, itemName: 'Araknis 520 Switch', invoicePoNumber: 'INV-5521', vendor: 'ADI', orderDate: '2026-11-01', qtyOrdered: 1, costPerUnit: '400.00' }).returning();
    const [owner] = await db.insert(PT.users).values({ email: 'pt@example.com', firstName: 'P', role: 'admin' }).returning();
    const [pkg] = await db.insert(PT.packages).values({ userId: owner!.id, trackingNumber: '1Z999AA10123456784', carrier: 'ups', name: 'Araknis rack shelf', poNumber: 'Smith' }).returning();
    await db.insert(PT.packages).values({ userId: owner!.id, trackingNumber: '1Z999AA10123456799', carrier: 'ups', name: 'Araknis old return', isReturn: true });

    const res = await asMike.get('/api/purchasing/returns/search?q=araknis');
    expect(res.status).toBe(200);
    const items = res.body.items as Array<Record<string, any>>;
    expect(items.map((i) => i.itemName)).toEqual(expect.arrayContaining(['Araknis 310 Switch', 'Araknis 110 Switch', 'Araknis 520 Switch', 'Araknis rack shelf']));
    expect(items.map((i) => i.itemName)).not.toContain('Araknis 210 Switch'); // not placed
    expect(items.map((i) => i.itemName)).not.toContain('Araknis old return'); // a return, not a delivery
    const hit = items.find((i) => i.id === sw.id)!;
    expect(hit).toMatchObject({ kind: 'order_line', vendor: 'Snap One Partner Store', orderNumber: 'SO-1319496', jobName: 'Emil Smith', poName: 'Emil Smith', quantity: 2, openReturnId: null });
    expect(items.find((i) => i.id === item!.id)).toMatchObject({ kind: 'project_item', vendor: 'ADI', orderNumber: 'INV-5521', jobName: 'Jones' });
    expect(items.find((i) => i.id === pkg!.id)).toMatchObject({ kind: 'package', orderNumber: 'Smith' });
    // Newest first: the 40-day-old B&H line comes after the 8-day-old Snap One line.
    expect(items.findIndex((i) => i.id === sw.id)).toBeLessThan(items.findIndex((i) => i.id === oldLine.id));
    // No prices: no money-like keys anywhere, and none of the seeded amounts as a value (ids may contain any digits).
    const keys: string[] = [];
    const values: unknown[] = [];
    const walk = (v: unknown) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.push(k); walk(x); } else values.push(v); };
    walk(res.body);
    expect(keys.filter((k) => /cost|price|cents|amount/i.test(k))).toEqual([]);
    expect(values.filter((v) => v === 30000 || v === 400 || v === '30000' || v === '400')).toEqual([]);
    expect((await asMike.get('/api/purchasing/returns/search?q=a')).body.items).toEqual([]);
  });

  it('requests a return from an order line (status requested, linked to its order) with a duplicate guard', async () => {
    const { asMike, asJules, mike } = await people();
    const { order, sw } = await ordered();
    const res = await request_(asMike, { source: 'order_line', sourceId: sw.id, quantity: 1, reasonKind: 'not_needed', preferredMethod: 'remy_decides' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({
      status: 'requested', statusLabel: 'Sent to GrokBot, waiting for the label', orderId: order.id, orderLineId: sw.id, itemName: 'Araknis 310 Switch',
      vendor: 'Snap One Partner Store', orderNumber: 'SO-1319496', poName: 'Emil Smith', reasonKind: 'not_needed', reason: 'Not needed', preferredMethod: 'remy_decides',
      requestedById: mike.id, createdByName: 'Mike Manager', quantity: 1,
    });
    expect(res.body.orderDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // The same line again: refused while the first is open; the search shows it.
    const again = await request_(asMike, { source: 'order_line', sourceId: sw.id, quantity: 1, reasonKind: 'damaged' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('duplicate_return');
    expect((await asMike.get('/api/purchasing/returns/search?q=310')).body.items[0].openReturnId).toBe(res.body.id);
    // More than was ordered, "other" without a note, free text without a vendor: refused.
    expect((await request_(asMike, { source: 'order_line', sourceId: (await ordered()).ap.id, quantity: 9, reasonKind: 'defective' })).status).toBe(400);
    expect((await request_(asMike, { source: 'free', itemName: 'Mount', quantity: 1, reasonKind: 'other' })).status).toBe(400);
    expect((await request_(asMike, { source: 'free', itemName: 'Mount', quantity: 1, reasonKind: 'wrong_item' })).body.code).toBe('vendor_required');
    const free = await request_(asMike, { source: 'free', itemName: 'Sanus VLT7 mount', vendor: 'Amazon', orderNumber: '112-1234567-1234567', quantity: 2, reasonKind: 'wrong_item', preferredMethod: 'drop_off', notes: 'Box unopened' });
    expect(free.status).toBe(201);
    expect(free.body).toMatchObject({ source: 'free', vendor: 'Amazon', method: 'drop_off', preferredMethodLabel: 'Drop off', orderId: null });
    // The order's history says so; the order page lists the return.
    const detail = (await asMike.get(`/api/purchasing/orders/${order.id}`)).body;
    expect(detail.events.some((e: { summary: string }) => /Return requested for 1 × Araknis 310 Switch/.test(e.summary))).toBe(true);
    expect(detail.returns.map((r: { id: string }) => r.id)).toContain(res.body.id);
    // Technicians have no Purchasing (D-39): they can neither search nor request.
    expect((await asJules.get('/api/purchasing/returns/search?q=araknis')).status).toBe(403);
    expect((await request_(asJules, { source: 'free', itemName: 'x', vendor: 'y', quantity: 1, reasonKind: 'damaged' })).status).toBe(403);
    // The list shows requested returns first, with the hand-off state.
    const list = (await asMike.get('/api/purchasing/returns')).body.items;
    expect(list[0].status).toBe('requested');
    expect(list.find((r: { id: string }) => r.id === res.body.id).handoff).toMatchObject({ status: 'held', held: 'GrokBot switch off' });
  });
});

describe('PUR-140 the GrokBot push', () => {
  const grokOn = () => {
    process.env.GROK_WEBHOOK_URL = webhookUrl;
    process.env.GROK_WEBHOOK_KEY = 'test-webhook-only';
    resetEnvCache();
  };

  it('is held while the switch is off (even with sending on), once per request; the outbox sends it once when allowed', async () => {
    const { asMike, ben } = await people();
    const { sw } = await ordered();
    grokOn();
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    const r = (await request_(asMike, { source: 'order_line', sourceId: sw.id, quantity: 2, reasonKind: 'damaged' })).body;
    let [f] = await firings();
    expect(f).toMatchObject({ status: 'held' });
    expect(f!.summary).toMatch(/GrokBot switch off/);
    expect(f!.payload).toMatchObject({ type: 'return_requested', return_id: r.id, item: 'Araknis 310 Switch', quantity: 2, vendor: 'Snap One Partner Store', order_number: 'SO-1319496', reason: 'Damaged', claim_with: { list: 'returns_ready', claim: 'return_claim', report: 'return_report_label' } });
    expect(JSON.stringify(f!.payload)).not.toMatch(/Cents|30000|60000/);
    expect(await sendQueuedReturnPushes(db)).toEqual({ sent: 0, waiting: 1, dropped: 0 });
    expect(captures).toHaveLength(0);

    // Switched on but OUTBOUND_ENABLED off: still held, with the new reason on the return page.
    await setRuleSwitch(db, 'return_requested_grokbot', true, { id: ben.id, name: 'Ben' });
    process.env.OUTBOUND_ENABLED = 'false';
    resetEnvCache();
    await sendQueuedReturnPushes(db);
    expect((await asMike.get(`/api/purchasing/returns/${r.id}`)).body.handoff).toMatchObject({ status: 'held', held: 'sending is off (OUTBOUND_ENABLED)' });
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    expect(await sendQueuedReturnPushes(db)).toEqual({ sent: 1, waiting: 0, dropped: 0 });
    expect(await sendQueuedReturnPushes(db)).toEqual({ sent: 0, waiting: 0, dropped: 0 });
    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({ type: 'return_requested', return_id: r.id });
    [f] = await firings();
    expect(f!.status).toBe('sent');

    // With everything on, a new request is pushed right away, once.
    const free = (await request_(asMike, { source: 'free', itemName: 'Sanus mount', vendor: 'Amazon', quantity: 1, reasonKind: 'wrong_item' })).body;
    expect(captures).toHaveLength(2);
    expect(captures[1]).toMatchObject({ return_id: free.id, vendor: 'Amazon' });
    expect((await asMike.get(`/api/purchasing/returns/${free.id}`)).body.handoff.status).toBe('sent');
  });

  it('a held push for a return GrokBot already took (or that was closed) is never sent', async () => {
    const { asMike, asBen, ben } = await people();
    const { sw } = await ordered();
    const r = (await request_(asMike, { source: 'order_line', sourceId: sw.id, quantity: 1, reasonKind: 'damaged' })).body;
    const remy = await token(asBen, ben.id);
    expect((await tool(remy, 'return_claim', { returnId: r.id })).status).toBe(200);
    grokOn();
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    await setRuleSwitch(db, 'return_requested_grokbot', true, { id: ben.id, name: 'Ben' });
    expect(await sendQueuedReturnPushes(db)).toEqual({ sent: 0, waiting: 0, dropped: 1 });
    expect(captures).toHaveLength(0);
  });

  it('the outbox runs in the automations-frequent job', () => {
    expect(listJobs().map((j) => j.name)).toContain('automations-frequent');
  });
});

describe('PUR-141..145 Remy: ready, claim, label, failed, update', () => {
  async function requested() {
    const ctx = await people();
    const o = await ordered();
    const r = (await request_(ctx.asMike, { source: 'order_line', sourceId: o.sw.id, quantity: 1, reasonKind: 'defective', reasonNote: 'Port 3 dead', notes: 'In the original box' })).body;
    const remy = await token(ctx.asBen, ctx.ben.id);
    return { ...ctx, ...o, r, remy };
  }

  it('lists requested returns with what Remy needs, and the claim is a lock', async () => {
    const { asBen, ben, r, remy } = await requested();
    const ready = await tool(remy, 'returns_ready');
    expect(ready.status, JSON.stringify(ready.body)).toBe(200);
    expect(ready.body.result!.returns).toHaveLength(1);
    expect(ready.body.result!.returns[0]).toMatchObject({
      returnId: r.id, item: 'Araknis 310 Switch', quantity: 1, vendor: 'Snap One Partner Store', orderNumber: 'SO-1319496', poName: 'Emil Smith',
      reason: 'Defective', reasonDetail: 'Defective: Port 3 dead', notes: 'In the original box', preferredMethod: 'remy_decides',
      shipFrom: { name: 'NextFab' },
    });
    expect(ready.body.result!.returns[0].orderDate).toMatch(/^\d{4}-/);
    expect(JSON.stringify(ready.body)).not.toMatch(/Cents|30000/);

    expect((await tool(remy, 'return_claim', { returnId: r.id })).body.result).toMatchObject({ returnId: r.id, claim: { by: 'Remy' } });
    const other = await token(asBen, ben.id, 'Second bot');
    const second = await tool(other, 'return_claim', { returnId: r.id });
    expect(second.status).toBe(409);
    expect(second.body.message).toMatch(/Already claimed by Remy/);
    expect((await tool(other, 'returns_ready')).body.result!.returns).toHaveLength(0);
    expect((await tool(remy, 'returns_ready')).body.result!.returns).toHaveLength(1); // its own claim
    expect((await tool(other, 'return_report_failed', { returnId: r.id, reason: 'nope' })).body.message).toMatch(/Another bot holds/);
    // A claim that ran out can be taken over.
    await db.update(purchaseReturns).set({ claimExpiresAt: new Date(Date.now() - 1000) }).where(eq(purchaseReturns.id, r.id));
    expect((await tool(other, 'return_claim', { returnId: r.id })).status).toBe(200);
  });

  it('a base64 label moves the return to Label ready, is stored privately, tells the requester and Ben, and its tracking becomes a ProTrack return', async () => {
    const { asMike, asJules, asBen, mike, ben, jules, r, remy } = await requested();
    expect((await tool(remy, 'return_report_label', { returnId: r.id, labelBase64: PDF.toString('base64'), labelFilename: 'label.pdf', labelContentType: 'application/pdf' })).body.message).toMatch(/Claim the return first/);
    await tool(remy, 'return_claim', { returnId: r.id });
    const rep = await tool(remy, 'return_report_label', {
      returnId: r.id, labelBase64: PDF.toString('base64'), labelFilename: 'snap-one-rma.pdf', labelContentType: 'application/pdf',
      rmaNumber: 'RMA-55123', method: 'drop_off', returnWindowEnds: '2027-01-10', carrier: 'UPS', trackingNumber: '1Z 999 AA1 0123456784', instructions: 'Drop at any UPS store',
    });
    expect(rep.status, JSON.stringify(rep.body)).toBe(200);
    expect(rep.body.result).toMatchObject({ status: 'label_ready', labelStored: true, packageLinked: true });

    const view = (await asMike.get(`/api/purchasing/returns/${r.id}`)).body;
    expect(view).toMatchObject({ status: 'label_ready', rmaNumber: 'RMA-55123', method: 'drop_off', windowEndsOn: '2027-01-10', carrier: 'ups', trackingNumber: '1Z999AA10123456784', instructions: 'Drop at any UPS store', labelReportedByName: 'Remy' });
    expect(view.label).toMatchObject({ filename: 'snap-one-rma.pdf', contentType: 'application/pdf' });
    expect(view.order).toMatchObject({ vendorOrderNumber: 'SO-1319496' });
    // Private file with the Purchasing permission: Mike opens it, a technician cannot.
    const [file] = await db.select().from(files).where(eq(files.id, view.label.id));
    expect(file).toMatchObject({ module: 'purchasing', entity: 'purchase_return', entityId: r.id });
    const dl = await asMike.get(view.label.url);
    expect(dl.status).toBe(200);
    expect(dl.headers['content-disposition']).toMatch(/^inline/);
    expect((await asJules.get(view.label.url)).status).toBe(404);
    // The requester and Ben are told; nobody else.
    for (const u of [mike, ben]) {
      const n = await db.select().from(notifications).where(and(eq(notifications.userId, u.id), eq(notifications.kind, 'return_label_ready')));
      expect(n).toHaveLength(1);
      expect(n[0]).toMatchObject({ title: 'Return label ready for Araknis 310 Switch', url: `/protrack/returns/${r.id}` });
    }
    expect(await db.select().from(notifications).where(and(eq(notifications.userId, jules.id), eq(notifications.kind, 'return_label_ready')))).toHaveLength(0);
    // The tracking number is a ProTrack *return* package: on the Returns tab, not in the receiving feed.
    const [pkg] = await db.select().from(PT.packages).where(eq(PT.packages.trackingNumber, '1Z999AA10123456784'));
    expect(pkg).toMatchObject({ isReturn: true, name: 'Araknis 310 Switch', description: null, deliveryLocation: 'Snap One Partner Store', poNumber: 'RMA-55123' });
    expect(view.packageId).toBe(pkg!.id);
    const tab = (await asBen.get('/api/protrack/packages/returns')).body;
    expect(tab.packages[0]).toMatchObject({ id: pkg!.id, purchaseReturn: { id: r.id, rmaNumber: 'RMA-55123', status: 'label_ready', vendor: 'Snap One Partner Store' } });
    expect(tab.canOpenReturn).toBe(true);
    const techTab = (await asJules.get('/api/protrack/packages/returns')).body;
    expect(techTab.canOpenReturn).toBe(false);
    expect(JSON.stringify(techTab)).not.toMatch(/refund_?(expected|received)|Cents/i);
    expect((await asBen.get('/api/protrack/packages')).body.map((p: { id: string }) => p.id)).not.toContain(pkg!.id);
    expect((await asBen.get('/api/protrack/packages/active')).body.map((p: { id: string }) => p.id)).not.toContain(pkg!.id);
    expect((await asBen.get('/api/protrack/packages/counts')).body).toMatchObject({ deployed: 0, processed: 0, canceled: 0 });
    // A label can't be reported twice.
    expect((await tool(remy, 'return_report_label', { returnId: r.id, labelBase64: PDF.toString('base64') })).status).toBe(409);
  });

  it('a label link is downloaded once (https only, PDF/PNG/JPEG, under 3 MB) and stored privately', async () => {
    const { asMike, r, remy } = await requested();
    await tool(remy, 'return_claim', { returnId: r.id });
    const fetched: string[] = [];
    setLabelFetch(async (url) => {
      fetched.push(url);
      if (url.endsWith('/page.html')) return new Response('<html>Sign in</html>', { headers: { 'content-type': 'text/html' } });
      if (url.endsWith('/huge.pdf')) return new Response('x', { headers: { 'content-type': 'application/pdf', 'content-length': '9000000' } });
      return new Response(PNG, { headers: { 'content-type': 'image/png' } });
    });
    expect((await tool(remy, 'return_report_label', { returnId: r.id, labelUrl: 'http://vendor.example/label.png' })).body.message).toMatch(/must be https/);
    expect((await tool(remy, 'return_report_label', { returnId: r.id, labelUrl: 'https://vendor.example/page.html' })).body.message).toMatch(/PDF, PNG or JPEG/);
    expect((await tool(remy, 'return_report_label', { returnId: r.id, labelUrl: 'https://vendor.example/huge.pdf' })).body.message).toMatch(/under 3 MB/);
    const ok = await tool(remy, 'return_report_label', { returnId: r.id, labelUrl: 'https://vendor.example/labels/RMA-9.png', rmaNumber: 'RMA-9' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(fetched).toEqual(['https://vendor.example/page.html', 'https://vendor.example/huge.pdf', 'https://vendor.example/labels/RMA-9.png']);
    const view = (await asMike.get(`/api/purchasing/returns/${r.id}`)).body;
    expect(view.label).toMatchObject({ filename: 'RMA-9.png', contentType: 'image/png' });
    expect(view.packageId).toBeNull(); // no tracking yet
    const dl = await asMike.get(view.label.url);
    expect(Buffer.compare(dl.body as Buffer, PNG)).toBe(0);
  });

  it('a failed report releases the claim and tells the requester and Ben; it can be sent to GrokBot again', async () => {
    const { asMike, mike, ben, r, remy } = await requested();
    await tool(remy, 'return_claim', { returnId: r.id });
    const failed = await tool(remy, 'return_report_failed', { returnId: r.id, reason: 'Snap One says the return window closed' });
    expect(failed.body.result).toMatchObject({ status: 'failed' });
    const view = (await asMike.get(`/api/purchasing/returns/${r.id}`)).body;
    expect(view).toMatchObject({ status: 'failed', failureReason: 'Snap One says the return window closed', claimExpiresAt: null });
    for (const u of [mike, ben]) {
      expect((await db.select().from(notifications).where(and(eq(notifications.userId, u.id), eq(notifications.kind, 'return_failed'))))[0]?.body).toBe('Snap One says the return window closed');
    }
    expect((await tool(remy, 'returns_ready')).body.result!.returns).toHaveLength(0);
    const again = await asMike.post(`/api/purchasing/returns/${r.id}/resend`);
    expect(again.body).toMatchObject({ status: 'requested', failureReason: null });
    expect((await tool(remy, 'returns_ready')).body.result!.returns).toHaveLength(1);
    expect((await firings()).length).toBe(2); // a new request is a new push
  });

  it('updates: shipped and refunds; refund amounts only from an admin token and only shown to admins', async () => {
    const { asBen, asMike, mike, r, remy } = await requested();
    expect((await tool(remy, 'return_report_update', { returnId: r.id, status: 'sent' })).status).toBe(409); // label first
    await tool(remy, 'return_claim', { returnId: r.id });
    await tool(remy, 'return_report_label', { returnId: r.id, labelBase64: PDF.toString('base64') });
    const mikeBot = await token(asBen, mike.id, 'Mike bot');
    expect((await tool(mikeBot, 'return_report_update', { returnId: r.id, status: 'refunded', refundAmount: 300 })).body.message).toMatch(/Refund amounts are for admins/);
    expect((await tool(remy, 'return_report_update', { returnId: r.id, status: 'sent', trackingNumber: '1Z999AA10123456785' })).body.result).toMatchObject({ status: 'sent', packageLinked: true });
    expect((await tool(remy, 'return_report_update', { returnId: r.id, status: 'refunded', refundAmount: 299.5 })).body.result!.status).toBe('refunded');
    expect((await asBen.get(`/api/purchasing/returns/${r.id}`)).body).toMatchObject({ refundReceivedCents: 29_950, refundHidden: false });
    expect((await asMike.get(`/api/purchasing/returns/${r.id}`)).body).toMatchObject({ refundReceivedCents: null, refundHidden: true, status: 'refunded' });
    expect(JSON.stringify((await asMike.get('/api/purchasing/returns?all=1')).body)).not.toMatch(/29950/);
  });
});

describe('PUR-136, PUR-137, PUR-146, TRK-118..122 waiting, dropped off, delivered to the vendor', () => {
  it('Ben hears once when no label came after the setting (30 minutes by default)', async () => {
    const { asMike, ben, mike } = await people();
    const r = (await request_(asMike, { source: 'free', itemName: 'Sanus mount', vendor: 'Amazon', quantity: 1, reasonKind: 'wrong_item' })).body;
    expect(await checkWaitingReturns(db)).toBe(0);
    const later = new Date(Date.now() + 31 * 60_000);
    expect(await checkWaitingReturns(db, later)).toBe(1);
    expect(await checkWaitingReturns(db, later)).toBe(0);
    const n = await db.select().from(notifications).where(and(eq(notifications.userId, ben.id), eq(notifications.kind, 'return_waiting')));
    expect(n).toHaveLength(1);
    expect(n[0]!.title).toBe('No return label yet for Sanus mount');
    expect(n[0]!.body).toMatch(/Held: GrokBot switch off/);
    expect(await db.select().from(notifications).where(and(eq(notifications.userId, mike.id), eq(notifications.kind, 'return_waiting')))).toHaveLength(0);
    // The setting moves it (admins).
    const s = (await (await loggedIn('ben@example.com')).get('/api/purchasing/settings')).body.value;
    expect(s.returnLabelWaitMinutes).toBe(30);
  });

  it('a person marks it dropped off with tracking; the carrier delivering it to the vendor moves it to waiting for the refund, with no receiving notification', async () => {
    const { asMike, asJules, ben } = await people();
    const r = (await request_(asMike, { source: 'free', itemName: 'Sanus mount', vendor: 'Amazon', quantity: 1, reasonKind: 'wrong_item' })).body;
    expect((await asJules.post(`/api/purchasing/returns/${r.id}/shipped`).send({})).status).toBe(403);
    expect((await asMike.post(`/api/purchasing/returns/${r.id}/shipped`).send({ trackingNumber: 'abc' })).status).toBe(400);
    const shipped = await asMike.post(`/api/purchasing/returns/${r.id}/shipped`).send({ trackingNumber: '1Z999AA10123456786', carrier: 'UPS' });
    expect(shipped.body).toMatchObject({ status: 'sent', shippedByName: 'Mike Manager', trackingNumber: '1Z999AA10123456786', carrier: 'ups' });
    const pkgId = shipped.body.packageId as string;
    expect(pkgId).toBeTruthy();
    // Delivered (a carrier refresh or a person in ProTrack) → the return is delivered to the vendor.
    const before = (await db.select().from(notifications)).length;
    const res = await asJules.patch(`/api/protrack/packages/${pkgId}/status`).send({ status: 'delivered' });
    expect(res.status).toBe(200);
    const after = (await asMike.get(`/api/purchasing/returns/${r.id}`)).body;
    expect(after.status).toBe('refund_pending');
    expect(after.deliveredAt).toBeTruthy();
    expect((await db.select().from(notifications)).length).toBe(before); // no "Delivered" message for receiving
    expect((await db.select().from(notifications).where(eq(notifications.userId, ben.id))).some((n) => /Delivered/.test(n.title))).toBe(false);
    // Delivered again does nothing new.
    await storage.updatePackage(pkgId, { status: 'delivered' });
    expect((await asMike.get(`/api/purchasing/returns/${r.id}`)).body.deliveredAt).toBe(after.deliveredAt);
  });

  it('a package marked as a return by hand moves from the receiving feed to the Returns tab (edit permission)', async () => {
    const { asJules, asBen } = await people();
    await createUser({ email: 'va@example.com', role: 'virtual_assistant', name: 'Val' });
    const created = await asJules.post('/api/protrack/packages').send({ trackingNumber: '1Z999AA10123456787', carrier: 'ups', name: 'Wrong amp' });
    expect(created.status, JSON.stringify(created.body)).toBeLessThan(300);
    const id = created.body.id as string;
    expect((await asBen.get('/api/protrack/packages/active')).body.map((p: { id: string }) => p.id)).toContain(id);
    const marked = await asJules.post(`/api/protrack/packages/${id}/return`).send({ isReturn: true });
    expect(marked.body.isReturn).toBe(true);
    expect((await asBen.get('/api/protrack/packages/active')).body.map((p: { id: string }) => p.id)).not.toContain(id);
    expect((await asBen.get('/api/protrack/packages/returns')).body.packages.map((p: { id: string; purchaseReturn: unknown }) => [p.id, p.purchaseReturn])).toEqual([[id, null]]);
    expect((await asBen.get('/api/protrack/packages/counts')).body.deployed).toBe(0);
    expect((await asJules.post(`/api/protrack/packages/${id}/return`).send({ isReturn: false })).body.isReturn).toBe(false);
    expect((await asBen.get('/api/protrack/packages/active')).body.map((p: { id: string }) => p.id)).toContain(id);
  });
});
