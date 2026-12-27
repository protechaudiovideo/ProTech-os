// The job lifecycle (docs/features/lifecycle.md, LIF-xxx): stage gates, kickoff and readiness, change orders,
// daily reports, logins, client messages (off by default, never sent with OUTBOUND_ENABLED off), My day and
// the bot tools.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { products, clientDocuments } from '@shared/schema';
import { fieldPrice } from '@shared/field-change';
import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import {
  auditLog, changeOrderItems, changeOrders, jobLifecycle, clientComms, customers, intakes, jobLogins, lifecyclePurchaseRequests, notifications, projects as coreProjects, properties,
  smsMessages, timelineEvents,
} from '@shared/schema';
import * as P from '@shared/schema/projects';
import { changeOrderTotals, isCatchAll, lineAmountCents } from '@shared/lifecycle';
import { resetEnvCache } from '../../server/env';
import { resetProjectsApp } from '../../server/projects';
import { getJobSummary } from '../../server/spine/summary';
import { lineReadiness } from '../../server/lifecycle/readiness';
import { onOrderOutsideScope, setPurchasingHooks } from '../../server/lifecycle/purchasing-hooks';
import { setChangeOrderApprovalHandler } from '../../server/lifecycle/approvals';
import { dispatchComms, prepareComms } from '../../server/lifecycle/comms';
import { missingDailyReports } from '../../server/lifecycle/daily-reports';
import { weeklyUnsentChangeOrders } from '../../server/lifecycle/jobs';
import { addDays, localDate, localTime } from '../../server/lifecycle/store';
import { resetAutosmsSeed, ensureSeeded, updateSettings } from '../../server/autosms/core';
import { setClickSendFetch } from '../../server/autosms/clicksend';
import { setEmailSender } from '../../server/platform/email';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const KEY = randomBytes(32).toString('base64');
beforeAll(() => {
  process.env.DATA_ENCRYPTION_KEY = KEY;
  resetEnvCache();
});
afterAll(() => {
  delete process.env.DATA_ENCRYPTION_KEY;
  resetEnvCache();
});

let clicksendCalls = 0;
beforeEach(async () => {
  await resetDb();
  resetProjectsApp();
  resetAutosmsSeed();
  setPurchasingHooks(null);
  setChangeOrderApprovalHandler(null);
  clicksendCalls = 0;
  setClickSendFetch(async () => { clicksendCalls++; return new Response('{}', { status: 500 }); });
});
afterEach(() => {
  setClickSendFetch(null);
  setEmailSender(undefined);
  delete process.env.OUTBOUND_ENABLED;
  resetEnvCache();
});

async function people() {
  const admin = await createUser({ email: 'ben@example.com', role: 'admin', name: 'Ben Admin' });
  const pm = await createUser({ email: 'mike@example.com', role: 'project_manager', name: 'Mike Manager' });
  const tech = await createUser({ email: 'jules@example.com', role: 'technician', name: 'Jules Tech' });
  const tech2 = await createUser({ email: 'alman@example.com', role: 'technician', name: 'Alman Tech' });
  await createUser({ email: 'val@example.com', role: 'virtual_assistant', name: 'Val Assistant' });
  return {
    admin, pm, tech, tech2,
    ben: await loggedIn('ben@example.com'), mike: await loggedIn('mike@example.com'), jules: await loggedIn('jules@example.com'),
    alman: await loggedIn('alman@example.com'), val: await loggedIn('val@example.com'),
  };
}

/** A customer, a job, and a materials list linked to it. */
async function job(lines: Array<{ name: string; qty: number; status?: string; staged?: boolean; ordered?: number }> = []) {
  const [c] = await db.insert(customers).values({ displayName: 'Emil Smith', firstName: 'Emil', email: 'emil@example.com', mobile: '(215) 555-0101' }).returning();
  await db.insert(properties).values({ customerId: c!.id, address1: '12 Elm St', city: 'Philadelphia', state: 'PA', postalCode: '19103' });
  const [j] = await db.insert(coreProjects).values({ customerId: c!.id, name: 'Kitchen and theater', number: 'P-68', dtoolsId: 'dt-68', dtoolsStageGroup: 'In Progress', dtoolsStage: 'Ordering' }).returning();
  const [list] = await db.insert(P.projects).values({ name: 'Kitchen list', coreProjectId: j!.id }).returning();
  const items = [];
  for (const l of lines) {
    const [i] = await db.insert(P.items).values({ projectId: list!.id, itemName: l.name, qtyRequired: l.qty, qtyOrdered: l.ordered ?? null, lastUpdatedStatus1: l.status ?? 'Not Ordered', inBinReady: l.staged ? 'Yes' : 'No' }).returning();
    items.push(i!);
  }
  return { customer: c!, job: j!, list: list!, items };
}

async function token(ben: Awaited<ReturnType<typeof loggedIn>>, userId: string, scopes: string[]) {
  const res = await ben.post('/api/admin/tokens').send({ name: 'GrokBot', userId, scopes });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.token as string;
}

async function mcpCall(t: string, name: string, args: Record<string, unknown> = {}) {
  const res = await request(app).post('/mcp').set('Authorization', `Bearer ${t}`).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  const text = String(res.body.result?.content?.[0]?.text ?? res.body.error?.message ?? '');
  return { isError: res.body.result?.isError === true || !!res.body.error, text, json: (() => { try { return JSON.parse(text); } catch { return undefined; } })() };
}

const stage = (body: { stages: Array<{ key: string; done: boolean; how: string | null; blockers: string[]; canConfirm: boolean }> }, key: string) => body.stages.find((s) => s.key === key)!;

describe('LIF-001..006 stage gates', () => {
  it('works stages out from module data, lists what is blocking, and only lets a project manager confirm the manual ones', async () => {
    const { mike, jules, ben } = await people();
    const { job: j } = await job([{ name: 'Sonos Amp', qty: 2, status: 'Not Ordered' }]);
    let res = await mike.get(`/api/lifecycle/jobs/${j.id}`);
    expect(res.status).toBe(200);
    expect(stage(res.body, 'lead')).toMatchObject({ done: true, how: 'auto' });
    expect(stage(res.body, 'proposal')).toMatchObject({ done: true }); // a D-Tools project
    expect(stage(res.body, 'accepted')).toMatchObject({ done: true }); // D-Tools "In Progress"
    expect(res.body.current.key).toBe('intake');
    expect(res.body.blocking.join(' ')).toContain('No site intake yet');
    expect(res.body.permissions).toMatchObject({ runsJobs: true, field: true });

    // Start site intake from the job (LIF-010): the intake gets the customer and the job.
    res = await mike.post(`/api/lifecycle/jobs/${j.id}/intake`).send({});
    expect(res.status).toBe(201);
    const [intake] = await db.select().from(intakes).where(eq(intakes.id, res.body.id));
    expect(intake).toMatchObject({ coreProjectId: j.id, customerId: j.customerId });
    res = await mike.get(`/api/lifecycle/jobs/${j.id}`);
    expect(stage(res.body, 'intake').done).toBe(true);
    expect(res.body.current.key).toBe('deposit_cleared');

    // A technician cannot confirm; reconciled cannot be confirmed by hand.
    expect((await jules.post(`/api/lifecycle/jobs/${j.id}/stages/deposit_cleared/confirm`).send({})).status).toBe(403);
    expect((await mike.post(`/api/lifecycle/jobs/${j.id}/stages/reconciled/confirm`).send({})).status).toBe(400);
    res = await mike.post(`/api/lifecycle/jobs/${j.id}/stages/deposit_cleared/confirm`).send({ note: 'Check cleared' });
    expect(res.status).toBe(200);
    expect(stage(res.body, 'deposit_cleared')).toMatchObject({ done: true, how: 'manual' });
    // D-51: the materials list is the list (no D-Tools comparison), so the next step is ordering.
    expect(stage(res.body, 'reconciled')).toMatchObject({ done: true, detail: 'Equipment list in Projects' });
    expect(res.body.current.key).toBe('ordered');
    expect(res.body.blocking.join(' ')).toContain('not ordered: Sonos Amp');
    const [a] = await db.select().from(auditLog).where(eq(auditLog.action, 'job.stage_confirmed'));
    expect(a).toBeTruthy();

    // Undo puts it back.
    res = await ben.delete(`/api/lifecycle/jobs/${j.id}/stages/deposit_cleared`);
    expect(stage(res.body, 'deposit_cleared').done).toBe(false);
  });

  it('Ready needs the kickoff checklist and the readiness check, and only then can a project manager mark it', async () => {
    const { mike, jules } = await people();
    const { job: j, items } = await job([
      { name: 'Sonos Amp', qty: 2, status: 'Staples' },
      { name: 'Gate sensor', qty: 1, status: 'Not Ordered' },
      { name: 'UniFi switch', qty: 1, status: 'In Transit', ordered: 1 },
    ]);
    let res = await mike.get(`/api/lifecycle/jobs/${j.id}`);
    const ready = stage(res.body, 'ready');
    expect(ready.done).toBe(false);
    expect(ready.canConfirm).toBe(false);
    expect(ready.blockers.join(' ')).toContain('Kickoff');
    expect(ready.blockers.join(' ')).toContain('Gate sensor');
    expect(ready.blockers.join(' ')).toContain('still in transit: UniFi switch');
    expect((await mike.post(`/api/lifecycle/jobs/${j.id}/stages/ready/confirm`).send({})).status).toBe(409);

    // Kickoff: a technician cannot tick it; the project manager does.
    expect((await jules.post(`/api/lifecycle/jobs/${j.id}/kickoff/pm_ack`).send({ done: true })).status).toBe(403);
    for (const k of ['kickoff_meeting', 'plan_markups', 'rack_design', 'pm_ack']) {
      res = await mike.post(`/api/lifecycle/jobs/${j.id}/kickoff/${k}`).send({ done: true });
      expect(res.status).toBe(200);
    }
    expect(res.body.kickoffDone).toBe(true);

    // Receipt counts matter. A location alone cannot prove all units arrived.
    await db.update(P.items).set({ qtyStaged: 2 }).where(eq(P.items.id, items[0]!.id));
    await db.update(P.items).set({ lastUpdatedStatus1: 'Staples', qtyStaged: 1 }).where(eq(P.items.id, items[1]!.id));
    await db.update(P.items).set({ lastUpdatedStatus1: 'Locker', qtyFromLocker: 1 }).where(eq(P.items.id, items[2]!.id));
    let r = await jules.get(`/api/lifecycle/jobs/${j.id}/readiness`);
    expect(r.body.totals).toMatchObject({ lines: 3, ready: 3, short: 0 });
    expect(r.body.pullList.map((p: { from: string }) => p.from)).toEqual(['NextFab', 'Locker']);
    expect(r.body.ready).toBe(false); // sundries
    expect((await jules.post(`/api/lifecycle/jobs/${j.id}/sundries`).send({ item: 'Not on the list', checked: true })).status).toBe(400);
    for (const s of r.body.sundries) r = await jules.post(`/api/lifecycle/jobs/${j.id}/sundries`).send({ item: s.item, checked: true });
    expect(r.body.ready).toBe(true);
    expect(JSON.stringify(r.body)).not.toMatch(/cost|price/i);

    res = await mike.get(`/api/lifecycle/jobs/${j.id}`);
    expect(stage(res.body, 'ready').canConfirm).toBe(true);
    res = await mike.post(`/api/lifecycle/jobs/${j.id}/stages/ready/confirm`).send({});
    expect(res.status).toBe(200);
    expect(stage(res.body, 'ready')).toMatchObject({ done: true, how: 'manual' });
  });

  it('readiness counts each line: on hand, in transit, short', () => {
    expect(lineReadiness({ id: '1', item_name: 'A', qty_required: 2, status: 'Staples' })).toMatchObject({ onHand: 0, inTransit: 0, short: 2, ready: false, status: 'NextFab' });
    expect(lineReadiness({ id: '2', item_name: 'B', qty_required: 3, qty_ordered: 2, status: 'Ordered' })).toMatchObject({ onHand: 0, inTransit: 2, short: 1, ready: false });
    expect(lineReadiness({ id: '3', item_name: 'C', qty_required: 1, status: 'Not Ordered', in_bin_ready: 'Yes' })).toMatchObject({ onHand: 1, ready: true, staged: true });
    expect(lineReadiness({ id: '4', item_name: 'D', qty_required: 4, status: 'Not Ordered', qty_staged: 1 })).toMatchObject({ onHand: 1, short: 3 });
    expect(lineReadiness({ id: '5', item_name: 'E', qty_required: 1, status: 'Client Supplied' })).toMatchObject({ ready: false });
  });

  it('a project manager schedules the job and picks the crew; the job summary counts racks, change orders, reports and logins', async () => {
    const { mike, jules, tech } = await people();
    const { job: j } = await job();
    expect((await jules.put(`/api/lifecycle/jobs/${j.id}/schedule`).send({ installStart: '2027-01-05' })).status).toBe(403);
    const res = await mike.put(`/api/lifecycle/jobs/${j.id}/schedule`).send({ installStart: '2027-01-05', installEnd: '2027-01-04' });
    expect(res.status).toBe(400);
    const ok = await mike.put(`/api/lifecycle/jobs/${j.id}/schedule`).send({ installStart: '2027-01-05', installEnd: '2027-01-07', crewUserIds: [tech.id] });
    expect(ok.status).toBe(200);
    expect(ok.body.schedule).toMatchObject({ installStart: '2027-01-05', installEnd: '2027-01-07', crew: [{ name: 'Jules Tech' }] });
    expect(stage(ok.body, 'scheduled').done).toBe(true);
    const s = await getJobSummary(db, j.id);
    expect(s!.counts).toMatchObject({ racks: 0, changeOrderLines: 0, dailyReports: 0, logins: 0 });
  });
});

describe('LIF-040..049 change orders', () => {
  it('field capture, office pricing at the change-order rate, credits need a promise, send for approval, Ben approves', async () => {
    const { mike, jules, ben, val, admin } = await people();
    const { job: j } = await job();
    const routed: string[] = [];

    // A technician captures a change (photo + note): no prices.
    const photo = await jules.raw.post('/api/files?module=projects&entity=change_order_item').set('Origin', 'http://127.0.0.1').set('Host', '127.0.0.1')
      .set('Content-Type', 'image/png').set('X-Filename', 'wall.png').send(Buffer.from('89504e470d0a1a0a', 'hex'));
    expect(photo.status).toBe(201);
    let res = await jules.post(`/api/lifecycle/jobs/${j.id}/change-orders/items`).send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, description: 'Client wants a TV on the patio wall', note: 'Needs a weatherproof mount', photoFileId: photo.body.id });
    expect(res.status).toBe(201);
    const first = res.body;
    expect(first.seq).toBe(1);
    expect((await jules.post(`/api/lifecycle/jobs/${j.id}/change-orders/items`).send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, description: 'Mount', unitPriceCents: 1000 })).status).toBe(403);
    expect((await jules.post(`/api/lifecycle/jobs/${j.id}/change-orders/items`).send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, description: 'extra parts' })).status).toBe(400);
    expect((await val.post(`/api/lifecycle/jobs/${j.id}/change-orders/items`).send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, description: 'Anything' })).status).toBe(403);

    // Charge at most two people even after a staffing change. Never guess when the count is absent.
    const work = { review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, kind: 'labor', description: 'Patio TV install', hours: 3 };
    const add = `/api/lifecycle/jobs/${j.id}/change-orders/items`;
    await mike.post(add).send(work).expect(400);
    res = await mike.post(add).send({ ...work, technicians: 1 }).expect(201);
    expect((await mike.get(`/api/lifecycle/jobs/${j.id}/change-orders`)).body.changeOrders[0].totalCents).toBe(37_500);
    await mike.patch(`/api/lifecycle/change-order-items/${res.body.id}`).send({ technicians: 3 }).expect(200);
    expect((await mike.post(`/api/lifecycle/jobs/${j.id}/change-orders/items`).send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, kind: 'credit', description: 'Goodwill credit', creditCents: 5000 })).status).toBe(400);
    res = await mike.post(`/api/lifecycle/jobs/${j.id}/change-orders/items`).send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, kind: 'credit', description: 'Goodwill credit', creditCents: 5000, promiseNote: 'Ben promised $50 off for the delay', promisedBy: 'Ben', promisedOn: '2026-12-01' });
    expect(res.status).toBe(201);
    expect(res.body.seq).toBe(1); // one rolling draft

    // The technician sees the lines without prices; the office sees totals.
    const techView = await jules.get(`/api/lifecycle/jobs/${j.id}/change-orders`);
    expect(techView.body.changeOrders[0].lines).toHaveLength(3);
    expect(JSON.stringify(techView.body.changeOrders)).not.toMatch(/Cents/);
    let office = await mike.get(`/api/lifecycle/jobs/${j.id}/change-orders`);
    const co = office.body.changeOrders[0];
    expect(co).toMatchObject({ status: 'draft', laborUnit: 'capped_technician_hour', laborRateCents: 12_500, unpriced: 1, totalCents: 75_000 - 5_000 });

    expect(co.lines).toContainEqual(expect.objectContaining({ kind: 'labor', technicians: 3, hours: 3 }));
    // Send needs every line priced.
    expect((await mike.post(`/api/lifecycle/change-orders/${co.id}/send`).send({})).status).toBe(400);
    expect((await jules.patch(`/api/lifecycle/change-order-items/${first.id}`).send({ unitPriceCents: 45_000 })).status).toBe(403);
    expect((await mike.patch(`/api/lifecycle/change-order-items/${first.id}`).send({ unitPriceCents: 45_000 })).status).toBe(200);
    setChangeOrderApprovalHandler(async (_db, r) => { routed.push(`${r.jobName}:${r.totalCents}`); return { channel: 'test-inbox' }; });
    res = await mike.post(`/api/lifecycle/change-orders/${co.id}/send`).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ready', routedTo: 'test-inbox' });
    expect(routed).toEqual(['Kitchen and theater:115000']);

    // The draft is locked: a new capture opens change order 2.
    res = await jules.post(`/api/lifecycle/jobs/${j.id}/change-orders/items`).send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, description: 'Add a second keypad by the door' });
    expect(res.body.seq).toBe(2);

    // Only Ben approves.
    expect((await mike.post(`/api/lifecycle/change-orders/${co.id}/approve`).send({})).status).toBe(403);
    res = await ben.post(`/api/lifecycle/change-orders/${co.id}/approve`).send({});
    expect(res.body.status).toBe('approved');
    const pdf = await mike.get(`/api/lifecycle/change-orders/${co.id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((await jules.get(`/api/lifecycle/change-orders/${co.id}/pdf`)).status).toBe(403);
    res = await mike.post(`/api/lifecycle/change-orders/${co.id}/mark-sent`).send({});
    expect(res.body.status).toBe('sent');
    const timeline = await db.select().from(timelineEvents).where(eq(timelineEvents.sourceRef, `change-order:${co.id}:sent`));
    expect(timeline).toHaveLength(1);
    void admin;
  });

  it('the default approval route notifies admins; sending back returns the lines to the draft', async () => {
    const { mike, ben, admin } = await people();
    const { job: j } = await job();
    await mike.post(`/api/lifecycle/jobs/${j.id}/change-orders/items`).send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, kind: 'equipment', description: 'Sonos Era 100', quantity: 2, unitPriceCents: 24_900 });
    const co = (await mike.get(`/api/lifecycle/jobs/${j.id}/change-orders`)).body.changeOrders[0];
    await mike.post(`/api/lifecycle/change-orders/${co.id}/send`).send({});
    const [n] = await db.select().from(notifications).where(and(eq(notifications.userId, admin.id), eq(notifications.kind, 'change_order_ready')));
    expect(n!.title).toContain('Change order 1 ready for you');
    expect(n!.url).toBe(`/projects/${j.id}?tab=change-orders`);
    const res = await ben.post(`/api/lifecycle/change-orders/${co.id}/decline`).send({ note: 'Price it with the new mount' });
    expect(res.body.status).toBe('declined');
    const list = (await mike.get(`/api/lifecycle/jobs/${j.id}/change-orders`)).body.changeOrders;
    const draft = list.find((c: { status: string }) => c.status === 'draft');
    expect(draft.seq).toBe(2);
    expect(draft.lines.map((l: { description: string }) => l.description)).toEqual(['Sonos Era 100']);

    // Weekly nudge for unsent change orders.
    expect(await weeklyUnsentChangeOrders(db, '2026-12-14')).toBe(1);
    const [w] = await db.select().from(notifications).where(eq(notifications.kind, 'change_orders_unsent'));
    expect(w!.title).toBe('1 job has unsent change orders ($498)');
  });

  it('purchasing and bots add to the draft once (dedupe), never as a catch-all line', async () => {
    const { ben, admin } = await people();
    const { job: j } = await job();
    const a = await onOrderOutsideScope(db, { jobId: j.id, description: 'Leon Horizon soundbar', quantity: 1, unitPriceCents: 120_000, orderLineRef: 'po-line-1' });
    const b = await onOrderOutsideScope(db, { jobId: j.id, description: 'Leon Horizon soundbar', quantity: 1, orderLineRef: 'po-line-1' });
    expect(a.deduped).toBe(false);
    expect(b.deduped).toBe(true);
    expect(b.item.id).toBe(a.item.id);
    await expect(onOrderOutsideScope(db, { jobId: j.id, description: 'Extra parts', quantity: 1, orderLineRef: 'po-line-2' })).rejects.toThrow(/catch-all/);

    const t = await token(ben, admin.id, ['crm:write']);
    const one = await mcpCall(t, 'change_order_add_item', { jobId: j.id, description: 'Add 2 in-ceiling speakers in the den', sourceRef: 'call-77' });
    expect(one.isError, one.text).toBe(false);
    expect(one.json).toMatchObject({ changeOrder: { number: 1, status: 'draft' }, alreadyThere: false });
    const two = await mcpCall(t, 'change_order_add_item', { jobId: j.id, description: 'Add two in ceiling speakers in the den', sourceRef: 'call-77' });
    expect(two.json.alreadyThere).toBe(true);
    const lines = await db.select().from(changeOrderItems).where(eq(changeOrderItems.jobId, j.id));
    expect(lines.map((l) => l.source).sort()).toEqual(['bot', 'purchasing']);

    const readOnly = await token(ben, admin.id, ['crm:read']);
    expect((await mcpCall(readOnly, 'change_order_add_item', { jobId: j.id, description: 'x' })).isError).toBe(true);
    const lc = await mcpCall(readOnly, 'job_lifecycle_get', { jobId: j.id });
    expect(lc.isError, lc.text).toBe(false);
    expect(lc.json.current.key).toBe('intake');
  });

  it('change-order math', () => {
    expect(isCatchAll('Extra parts')).toBe(true);
    expect(isCatchAll('misc')).toBe(true);
    expect(isCatchAll('Extra HDMI cable for the den')).toBe(false);
    expect(lineAmountCents({ kind: 'labor', quantity: 1, unitPriceCents: null, technicians: 3, hours: 2.5, creditCents: null }, 12_500)).toBe(93_750);
    expect(changeOrderTotals([
      { kind: 'equipment', quantity: 2, unitPriceCents: 100, technicians: null, hours: null, creditCents: null },
      { kind: 'credit', quantity: 1, unitPriceCents: null, technicians: null, hours: null, creditCents: 50 },
      { kind: 'scope', quantity: 1, unitPriceCents: null, technicians: null, hours: null, creditCents: null },
    ], 12_500)).toEqual({ totalCents: 150, unpriced: 1 });
  });
});

describe('LIF-060..065 daily report', () => {
  it('files the report on the timeline, turns "to order" into requests and scope changes into change-order lines, once', async () => {
    const { mike, jules, admin, tech, pm } = await people();
    const { job: j, customer } = await job();
    const date = localDate();
    const url = `/api/lifecycle/jobs/${j.id}/daily-reports`;
    await mike.put(url + '/lead').send({ date, revision: 0, leadId: tech.id, attendeeIds: [tech.id] }).expect(200);
    const body = {
      date, confirmed: true, revision: 1, decisions: { toOrder: 'yes', changeOrders: 'none', scopeChanges: 'yes' },
      done: 'Pulled wire to the den', left: 'Trim out', wentWell: 'Client happy', didntGoWell: 'Gate sensor missing', notes: '', changeOrders: '',
      toOrder: [{ item: 'Gate sensor', quantity: 1 }], scopeChanges: [{ description: 'Client wants a keypad in the garage' }],
    };
    let res = await jules.post(`/api/lifecycle/jobs/${j.id}/daily-reports`).send(body);
    expect(res.status).toBe(201);
    expect(res.body.purchaseRequests[0]).toMatchObject({ status: 'needed', system: 'lifecycle', deduped: false }); // technicians only flag
    res = await jules.post(`/api/lifecycle/jobs/${j.id}/daily-reports`).send({ ...body, revision: res.body.revision, notes: 'Updated' });
    expect(res.body.purchaseRequests[0].deduped).toBe(true);
    expect(res.body.changeOrderLines[0].deduped).toBe(true);
    expect(await db.select().from(lifecyclePurchaseRequests)).toHaveLength(1);
    expect(await db.select().from(changeOrderItems)).toHaveLength(1);

    const [t] = await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, customer.id));
    expect(t!.title).toContain('Daily report: Kitchen and theater');
    expect(t!.projectId).toBe(j.id);
    expect(t!.body).toContain('Gate sensor missing');
    const [n] = await db.select().from(notifications).where(and(eq(notifications.userId, admin.id), eq(notifications.kind, 'daily_report')));
    expect(n).toBeTruthy();

    // A project manager's "to order" is a request; Purchasing gets it through the hook when wired.
    const seen: string[] = [];
    setPurchasingHooks({ async createPurchaseRequest(_db, input) { seen.push(`${input.description}:${input.requestedBy.fieldOnly}`); return { id: 'pr-1', status: 'requested', deduped: false, system: 'purchasing' }; } });
    await mike.post(url).send(body).expect(403);
    const yesterday = addDays(date, -1);
    await mike.put(url + '/lead').send({ date: yesterday, revision: 0, leadId: pm.id, attendeeIds: [pm.id] }).expect(200);
    res = await mike.post(url).send({ ...body, date: yesterday,
      decisions: { ...body.decisions, scopeChanges: 'none' }, toOrder: [{ item: 'Keypad', quantity: 1 }], scopeChanges: [] });
    expect(res.body.purchaseRequests[0].system).toBe('purchasing');
    expect(seen).toEqual(['Keypad:false']);

    const list = await mike.get(`/api/lifecycle/jobs/${j.id}/daily-reports`);
    expect(list.body.reports).toHaveLength(2);
    const daily = await mcpCall(await token(await loggedIn('ben@example.com'), admin.id, ['crm:read']), 'daily_report_list', { jobId: j.id });
    expect(daily.json[0]).toHaveProperty('didntGoWell');
  });

  it('lists jobs being installed today without a report', async () => {
    const { mike, jules, tech } = await people();
    const { job: j } = await job();
    const today = localDate();
    await mike.put(`/api/lifecycle/jobs/${j.id}/schedule`).send({ installStart: addDays(today, -1), installEnd: addDays(today, 1) });
    expect((await missingDailyReports(db, today)).map((m) => m.jobId)).toEqual([j.id]);
    expect((await jules.get('/api/lifecycle/daily-reports/missing')).status).toBe(403);
    const url = `/api/lifecycle/jobs/${j.id}/daily-reports`;
    await mike.put(url + '/lead').send({ date: today, revision: 0, leadId: tech.id, attendeeIds: [tech.id] }).expect(200);
    await jules.post(url).send({ done: 'Racked', date: today, revision: 1, confirmed: true,
      decisions: { toOrder: 'none', changeOrders: 'none', scopeChanges: 'none' } }).expect(201);
    expect(await missingDailyReports(db, today)).toEqual([]);
  });
});

describe('LIF-080..083 logins', () => {
  it('encrypted; project managers add, technicians view and reveal (audited), others and bots cannot', async () => {
    const { mike, jules, val, ben, admin } = await people();
    const { job: j } = await job();
    expect((await jules.post(`/api/lifecycle/jobs/${j.id}/logins`).send({ label: 'Wi-Fi', password: 'x' })).status).toBe(403);
    let res = await mike.post(`/api/lifecycle/jobs/${j.id}/logins`).send({ label: 'Wi-Fi (main)', kind: 'wifi', username: 'SmithHome', password: 'correct-horse-77' });
    expect(res.status).toBe(201);
    const id = res.body.id;
    const [row] = await db.select().from(jobLogins).where(eq(jobLogins.id, id));
    expect(row!.sealed).not.toContain('correct-horse-77');

    res = await jules.get(`/api/lifecycle/jobs/${j.id}/logins`);
    expect(res.body.logins).toEqual([expect.objectContaining({ label: 'Wi-Fi (main)', kind: 'wifi' })]);
    expect(JSON.stringify(res.body)).not.toContain('correct-horse-77');
    res = await jules.post(`/api/lifecycle/jobs/${j.id}/logins/${id}/reveal`).send({});
    expect(res.body).toMatchObject({ username: 'SmithHome', password: 'correct-horse-77' });
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'job_login.revealed'));
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0])).not.toContain('correct-horse-77');

    expect((await val.get(`/api/lifecycle/jobs/${j.id}/logins`)).status).toBe(403);
    const t = await token(ben, admin.id, ['crm:read', 'crm:write']);
    expect((await request(app).post(`/api/lifecycle/jobs/${j.id}/logins/${id}/reveal`).set('Authorization', `Bearer ${t}`).send({})).status).toBe(403);

    res = await mike.patch(`/api/lifecycle/jobs/${j.id}/logins/${id}`).send({ password: 'new-pass-88' });
    expect(res.status).toBe(200);
    res = await ben.post(`/api/lifecycle/jobs/${j.id}/logins/${id}/reveal`).send({});
    expect(res.body).toMatchObject({ username: 'SmithHome', password: 'new-pass-88' });
    expect((await mike.delete(`/api/lifecycle/jobs/${j.id}/logins/${id}`)).status).toBe(200);
    expect((await jules.get(`/api/lifecycle/jobs/${j.id}/logins`)).body.logins).toEqual([]);
    expect(await db.select().from(jobLogins)).toHaveLength(1); // hidden, not deleted
  });
});

describe('LIF-050..055 client messages', () => {
  it('prepares messages from the install date; every kind is off by default and nothing is sent with sending off', async () => {
    const { mike, ben, jules } = await people();
    const { job: j } = await job();
    await ensureSeeded(db);
    const start = addDays(localDate(), 6);
    await mike.put(`/api/lifecycle/jobs/${j.id}/schedule`).send({ installStart: start });
    expect(await prepareComms(db)).toMatchObject({ prepared: 3 });
    expect(await prepareComms(db)).toMatchObject({ prepared: 0, moved: 0 });
    let rows = await db.select().from(clientComms).where(eq(clientComms.jobId, j.id));
    expect(rows.map((r) => r.kind).sort()).toEqual(['accounts_wifi_email', 'confirm_24h', 'morning_eta']);
    const confirm = rows.find((r) => r.kind === 'confirm_24h')!;
    expect(confirm.recipient).toBe('+12155550101');
    expect(confirm.body).toContain("We're scheduled to begin your project"); // the Auto SMS project template
    expect(confirm.dueAt.toISOString()).toBe(new Date(localTime(start, 9).getTime() - 86400_000).toISOString());

    // Everything due, all kinds off: nothing happens.
    const later = new Date(localTime(start, 8).getTime());
    expect(await dispatchComms(db, later)).toMatchObject({ handled: 0, off: 3 });

    // A moved install date moves the prepared messages.
    await mike.put(`/api/lifecycle/jobs/${j.id}/schedule`).send({ installStart: addDays(start, 2) });
    expect(await prepareComms(db)).toMatchObject({ moved: 3 });

    // Only admins switch kinds on.
    const settings = (await mike.get('/api/lifecycle/settings')).body;
    expect(Object.values(settings.comms.kinds).every((k) => !(k as { enabled: boolean }).enabled)).toBe(true);
    expect((await jules.get('/api/lifecycle/settings')).status).toBe(403);
    const on = { ...settings.comms, kinds: { ...settings.comms.kinds, confirm_24h: { ...settings.comms.kinds.confirm_24h, enabled: true }, accounts_wifi_email: { ...settings.comms.kinds.accounts_wifi_email, enabled: true } } };
    expect((await mike.put('/api/lifecycle/settings/comms').send(on)).status).toBe(403);
    expect((await ben.put('/api/lifecycle/settings/comms').send(on)).status).toBe(200);

    const drafts = (await ben.get('/api/lifecycle/jobs/'+j.id+'/comms')).body.comms;
    for (const c of drafts.filter((x:{kindOn:boolean}) => x.kindOn)) {
      await ben.post('/api/lifecycle/jobs/'+j.id+'/comms/'+c.id+'/review').send({version:c.version}).expect(200);
    }
    // Auto SMS in dry run: the text goes to Auto SMS history as dry run, never to ClickSend.
    const moved = addDays(start, 2);
    expect(await dispatchComms(db, localTime(addDays(moved, -4), 11))).toMatchObject({ handled: 1 }); // the T-4 email
    expect(await dispatchComms(db, localTime(addDays(moved,-1), 10))).toMatchObject({ handled: 2 }); // the confirmation and expired held email

    rows = await db.select().from(clientComms).where(eq(clientComms.jobId, j.id));
    expect(rows.find((r) => r.kind === 'confirm_24h')).toMatchObject({ status: 'held' });
    expect(rows.find((r) => r.kind === 'accounts_wifi_email')!.status).toBe('superseded');
    const [sms] = await db.select().from(smsMessages).where(eq(smsMessages.id, rows.find((r) => r.kind === 'confirm_24h')!.smsMessageId!));
    expect(sms!.status).toBe('dry_run');
    expect(await dispatchComms(db, localTime(moved, 8))).toMatchObject({ off: 1 });
    expect((await db.select().from(smsMessages).where(eq(smsMessages.id,sms.id)))[0].status).toBe('missed');
    expect(clicksendCalls).toBe(0);
  });

  it('with Auto SMS live but OUTBOUND_ENABLED off, the text is held; the confirmation is skipped when Auto SMS already sent one', async () => {
    const { mike, ben } = await people();
    const { job: j } = await job();
    await ensureSeeded(db);
    await updateSettings(db, { globalSendEnabled: true, sendMode: 'auto' });
    const start = addDays(localDate(), 2);
    await mike.put(`/api/lifecycle/jobs/${j.id}/schedule`).send({ installStart: start });
    await prepareComms(db);
    const on = (await mike.get('/api/lifecycle/settings')).body.comms;
    on.kinds.confirm_24h.enabled = true;
    on.kinds.morning_eta.enabled = true;
    const { saveSetting } = await import('../../server/lifecycle/store');
    await saveSetting(db, 'comms', on, null);
    const drafts = (await ben.get('/api/lifecycle/jobs/'+j.id+'/comms')).body.comms;
    for (const c of drafts.filter((x:{kindOn:boolean}) => x.kindOn)) {
      await ben.post('/api/lifecycle/jobs/'+j.id+'/comms/'+c.id+'/review').send({version:c.version}).expect(200);
    }
    // Auto SMS already confirmed this appointment.
    await db.insert(smsMessages).values({ phone: '+12155550101', direction: 'outbound', body: 'Confirming…', status: 'held', dedupeKey: 'cal-1:x:24h' });
    await dispatchComms(db, localTime(addDays(start,-1), 10));
    await dispatchComms(db, localTime(start, 8));
    const rows = await db.select().from(clientComms).where(eq(clientComms.jobId, j.id));
    expect(rows.find((r) => r.kind === 'confirm_24h')).toMatchObject({ status: 'skipped' });
    const eta = rows.find((r) => r.kind === 'morning_eta')!;
    expect(eta.status).toBe('held');
    expect(eta.detail).toContain('OUTBOUND_ENABLED');
    expect(clicksendCalls).toBe(0);
  });

  it('a project manager can skip a prepared message', async () => {
    const { mike, jules } = await people();
    const { job: j } = await job();
    await mike.put(`/api/lifecycle/jobs/${j.id}/schedule`).send({ installStart: addDays(localDate(), 10) });
    await prepareComms(db);
    const list = (await mike.get(`/api/lifecycle/jobs/${j.id}/comms`)).body.comms;
    expect(list).toHaveLength(3);
    expect(list.every((c: { kindOn: boolean }) => !c.kindOn)).toBe(true);
    expect((await jules.get(`/api/lifecycle/jobs/${j.id}/comms`)).status).toBe(403);
    const res = await mike.post(`/api/lifecycle/jobs/${j.id}/comms/${list[0].id}/skip`).send({});
    expect(res.body.comms.find((c: { id: string }) => c.id === list[0].id).status).toBe('skipped');
  });
});

describe('LIF-090..093 My day', () => {
  it('shows a technician the jobs scheduled today that are theirs or unassigned, with address and no prices', async () => {
    const { mike, jules, alman, tech } = await people();
    const { job: j } = await job([{ name: 'Sonos Amp', qty: 1, status: 'Van' }]);
    const today = localDate();
    await mike.put(`/api/lifecycle/jobs/${j.id}/schedule`).send({ installStart: today, crewUserIds: [tech.id] });
    await mike.post(`/api/lifecycle/jobs/${j.id}/logins`).send({ label: 'Wi-Fi', kind: 'wifi', password: 'pw-1' });
    let res = await jules.get('/api/lifecycle/my-day');
    expect(res.status).toBe(200);
    expect(res.body.jobs).toHaveLength(1);
    const day = res.body.jobs[0];
    expect(day).toMatchObject({ name: 'Kitchen and theater', assignedToMe: true, address: '12 Elm St, Philadelphia, PA 19103', reportSubmitted: false });
    expect(day.mapsUrl).toContain('google.com/maps');
    expect(day.logins).toEqual([expect.objectContaining({ label: 'Wi-Fi' })]);
    expect(day.readiness.lines[0]).toMatchObject({ name: 'Sonos Amp', status: 'Van', ready: false });
    expect(JSON.stringify(res.body)).not.toMatch(/pw-1|cost|price/i);
    // Another technician does not get someone else's job; the project manager sees every job today.
    expect((await alman.get('/api/lifecycle/my-day')).body.jobs).toHaveLength(0);
    expect((await mike.get('/api/lifecycle/my-day')).body.jobs).toHaveLength(1);
    expect((await (await loggedIn('val@example.com')).get('/api/lifecycle/my-day')).status).toBe(403);
    void sql;
  });
});

describe('Lifecycle MCP reads', () => {
  it('limits the day and daily reports to their intended callers and never exposes logins', async () => {
    const { ben, tech, tech2, pm } = await people();
    const { job: j, items } = await job([{ name: 'Rack amp', qty: 2, status: 'Locker' }]);
    const date = localDate();
    await db.insert(jobLifecycle).values({ jobId: j.id, installStart: date, crewUserIds: [tech.id] });
    await db.insert(jobLogins).values({ jobId: j.id, label: 'Secret login label', sealed: 'test-only' });
    const first = await token(ben, tech.id, ['crm:read']);
    const other = await token(ben, tech2.id, ['crm:read']);
    const manager = await token(ben, pm.id, ['crm:read']);
    const office = await createUser({ email: 'dispatch@example.com', role: 'virtual_assistant' });
    const nonField = await token(ben, office.id, ['crm:read']);
    const ready = await mcpCall(first, 'job_readiness', { jobId: j.id });
    expect(ready.json).toMatchObject({ jobId: j.id, hasMaterialsList: true, lines: [{ id: items[0]!.id, onHand: 0 }],
      pullList: [{ from: 'Locker', items: [{ quantity: 2 }] }] });
    const day = await mcpCall(first, 'job_my_day', { date });
    expect(day.json.jobs).toMatchObject([{ id: j.id, assignedToMe: true, reportSubmitted: false, siteReview: null }]);
    expect(new URL(day.json.jobs[0].mapsUrl).searchParams.get('query')).toBe('12 Elm St, Philadelphia, PA 19103');
    expect(day.text).not.toMatch(/logins?|sealed|test-only|Cents|costPerUnit/i);
    await db.insert(properties).values({ customerId: j.customerId!, address1: '8 Aspen Drive' });
    const held = await mcpCall(first, 'job_my_day', { date });
    expect(held.json.jobs).toMatchObject([{ id: j.id, address: null, mapsUrl: null, siteReview: { href: '/projects/' + j.id } }]);
    expect(held.text).not.toMatch(/Elm St|Aspen Drive|google.com|logins?|sealed|test-only/i);
    expect((await mcpCall(other, 'job_my_day', { date })).json.jobs).toEqual([]);
    expect((await mcpCall(manager, 'job_my_day', { date })).json.jobs).toHaveLength(1);
    expect((await mcpCall(first, 'job_my_day', { userId: pm.id })).isError).toBe(true);
    expect((await mcpCall(first, 'job_my_day', { date: '2026-02-30' })).isError).toBe(true);
    expect((await mcpCall(nonField, 'job_my_day')).isError).toBe(true);
    expect((await mcpCall(nonField, 'daily_report_list', { jobId: j.id })).isError).toBe(true);
    expect((await mcpCall(first, 'daily_report_missing')).isError).toBe(true);
    expect((await mcpCall(manager, 'daily_report_missing', { date })).json.missing).toMatchObject([{ jobId: j.id }]);
    expect(clicksendCalls).toBe(0);
  });

  it('reads back matching orders, blocks pricing and restricts the unsent queue even for read tokens', async () => {
    const { ben, tech, admin } = await people();
    const { job: j } = await job();
    const [draft, sent] = await db.insert(changeOrders).values([
      { jobId: j.id, seq: 1, status: 'draft', decisionNote: 'Private details', laborRateCents: 88888 },
      { jobId: j.id, seq: 2, status: 'sent', sentAt: new Date() },
    ]).returning();
    const [line] = await db.insert(changeOrderItems).values([
      { jobId: j.id, changeOrderId: draft!.id, kind: 'equipment', source: 'office', description: 'Patio TV', unitPriceCents: 99999, note: 'Private details' },
      { jobId: j.id, changeOrderId: draft!.id, kind: 'credit', source: 'office', description: 'Credit $57', promiseNote: 'Private details', creditCents: 5700 },
      { jobId: j.id, changeOrderId: draft!.id, kind: 'labor', source: 'office', description: 'Speaker cabling', hours: 1, technicians: 3 },
      { jobId: j.id, changeOrderId: sent!.id, kind: 'equipment', source: 'office', description: 'Switch' },
    ]).returning();
    const field = await token(ben, tech.id, ['crm:read']);
    const office = await token(ben, admin.id, ['crm:read']);
    const args = { jobId: j.id, lineId: line!.id, changeOrderId: draft!.id, q: 'patio', status: 'draft' };
    for (const caller of [field, office]) {
      const result = await mcpCall(caller, 'change_order_list', args);
      expect(result.json).toMatchObject({ total: 1, changeOrders: [{ id: draft!.id, number: 1, status: 'draft' }] });
      expect(result.json.changeOrders[0].lines).toContainEqual(expect.objectContaining({
        kind:'labor', hours:1, technicians:3, laborUnit:'technician_hour',
      }));
      expect(result.json.changeOrders[0].lines.find((l: {id: string}) => l.id === line!.id)).not.toHaveProperty('laborUnit');
      expect(result.text).not.toMatch(/Cents|:\s*(?:99999|88888)\b|Private details|\$57/);
      expect((await mcpCall(caller, 'change_order_list', { jobId: j.id, q: '$57' })).json.total).toBe(0);
      expect((await mcpCall(caller, 'change_order_list', { jobId: j.id, limit: 1, offset: 1 })).json.changeOrders[0].id).toBe(draft!.id);
    }
    expect((await mcpCall(field, 'change_order_unsent')).isError).toBe(true);
    const queue = await mcpCall(office, 'change_order_unsent', { q: 'smith' });
    expect(queue.json).toMatchObject({ total: 1, changeOrders: [{ id: draft!.id, jobId: j.id, lineCount: 3 }] });
    expect(queue.text).not.toMatch(/Cents|:\s*(?:99999|88888)\b|Private details/);
    expect(clicksendCalls).toBe(0);
  });
});

describe('Mobile field quotes', () => {
  const input = () => ({ requestId: randomUUID(), review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' as const }, kind: 'addition' as const, description: 'Mount the patio TV',
    technicians: 1, minutes: 120, separateTrip: false, schedule: 'This afternoon', items: [], discountCents: 0, reason: '' });

  it('preserves old office and field prices including an old discounted request replay', async () => {
    const { pm, mike } = await people();
    const { job: j } = await job();
    const base = '/api/lifecycle/jobs/' + j.id;
    const { technicians: _absent, ...legacy } = input();
    const original = { ...legacy, minutes: 60, discountCents: 20000, reason: 'Prior agreement' };
    const [prior, office] = await db.insert(changeOrders).values([
      { jobId: j.id, seq: 1, status: 'sent', field: original, laborRateCents: 25000, readyById: pm.id },
      { jobId: j.id, seq: 2, status: 'draft' },
    ]).returning();
    await db.insert(changeOrderItems).values([
      { jobId: j.id, changeOrderId: prior!.id, kind: 'labor', hours: 1, technicians: 1, description: 'Original installation', source: 'field' },
      { jobId: j.id, changeOrderId: prior!.id, kind: 'credit', creditCents: 20000, description: 'Adjustment', source: 'field' },
      { jobId: j.id, changeOrderId: office!.id, kind: 'labor', hours: 2, technicians: 3, description: 'Original labor', source: 'office' },
    ]);
    expect((await mike.post(base + '/field-change').send(original).expect(200)).body)
      .toMatchObject({ coId: prior!.id, totalCents: 5000, repeated: true });
    expect((await mike.get(base + '/change-orders')).body.changeOrders).toMatchObject([
      { laborUnit:'technician_hour', totalCents: 75000 },
      { laborUnit:'elapsed_crew_hour', totalCents: 5000 },
    ]);
  });

  it('rounds the full crew time once, with ties up and distinct trip minimums', () => {
    for (const [minutes, cents] of [[0, 0], [5, 6250], [30, 6250], [44, 6250], [45, 12500], [70, 12500], [90, 18750], [105, 25000], [120, 25000]]) {
      expect(fieldPrice({ ...input(), minutes }).totalCents).toBe(cents);
    }
    expect(fieldPrice({ ...input(), minutes: 5, separateTrip: true }).totalCents).toBe(12500);
  });

  it('charges at most two technicians and preserves both older billing units', () => {
    for (const technicians of [1, 2, 3]) {
      const office = lineAmountCents({ kind:'labor', technicians, hours:1, quantity:1, unitPriceCents:null, creditCents:null }, 12_500);
      const field = fieldPrice({ ...input(), technicians, minutes:60, separateTrip:false });
      const capped = lineAmountCents({ kind:'labor', technicians, hours:1, quantity:1, unitPriceCents:null, creditCents:null },
        12_500, 'capped_technician_hour');
      expect(capped).toBe(technicians === 1 ? 12500 : 25000);
      expect(office).toBe(technicians * 12_500);
      expect(field.laborCents).toBe(capped);
      expect(fieldPrice({ ...input(), technicians, minutes: 0, separateTrip: true }).totalCents).toBe(capped);
      expect(fieldPrice({ ...input(), technicians, minutes: 15 }).totalCents).toBe(capped! / 2);
      for (const count of [technicians, null]) {
        expect(lineAmountCents({ kind:'labor', technicians:count, hours:2, quantity:1, unitPriceCents:null, creditCents:null },
          12_500, 'elapsed_crew_hour')).toBe(25_000);
      }
    }
  });

  it('isolates approved field scope from draft, rechecks prices and deduplicates taps atomically', async () => {
    const { ben, mike, jules, val } = await people();
    const { job: j } = await job();
    const base = '/api/lifecycle/jobs/' + j.id;
    const url = base + '/field-change';
    const [tv] = await db.insert(products).values([{ name: 'TV bracket', model: 'WM1', unitPriceCents: 17900 },
      { name: 'Old TV bracket', unitPriceCents: 20000, isDiscontinued: true }]).returning();
    const data = { ...input(), items: [{ productId: tv.id, quantity: 2, unitPriceCents: 17900 }], discountCents: 1000, reason: 'Private gesture' };
    await jules.post(base + '/change-orders/items').send({ review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, kind: 'scope', description: 'Unrelated speaker' }).expect(201);
    await jules.get(url + '/products?q=TV').expect(403);
    await val.post(url).send(data).expect(403);
    await jules.post(url).send(data).expect(403);
    expect((await mike.get(url + '/products?q=TV')).body.products).toEqual([{ id: tv.id, name: tv.name, sku: 'WM1', priceCents: 17900 }]);
    for (const update of [{ reason: '' }, { schedule: '' }, { technicians: undefined }, { technicians: 0 }, { technicians: 1.5 }, { discountCents: 100000 }, { description: 'extra parts' }]) {
      await mike.post(url).send({ ...data, ...update }).expect(400);
    }
    await mike.post(url).send({ ...data, items: [{ ...data.items[0], unitPriceCents: 1 }] }).expect(409);
    const results = await Promise.all([mike.post(url).send(data), mike.post(url).send(data)]);
    expect(results.map(r => r.status).sort()).toEqual([200, 201]);
    expect(results[0].body.coId).toBe(results[1].body.coId);
    await mike.post(url).send({ ...data, minutes: 90 }).expect(409);
    const { changeOrders: orders } = (await mike.get(base + '/change-orders')).body;
    expect(orders).toMatchObject([{ seq: 2, status: 'ready', scopeAccepted:false, totalCents: 59800, field: data },
      { seq: 1, status: 'draft', lines: [{ description: 'Unrelated speaker' }] }]);
    expect((await jules.get(base + '/change-orders')).text).not.toMatch(/Private gesture|59800|17900/);
    expect(await db.select().from(clientDocuments)).toHaveLength(0);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'change_order.field_prepared'))).toHaveLength(1);
    const extra = { ...input(), kind: 'extension', minutes: 60, parentId: orders[0].id };
    await mike.post(url).send(extra).expect(409);
    const now = new Date();
    await mike.post('/api/lifecycle/change-orders/' + orders[0].id + '/approve').send({}).expect(403);
    await ben.post('/api/lifecycle/change-orders/' + orders[0].id + '/approve').send({}).expect(200);
    await db.update(changeOrders).set({ status:'sent' }).where(eq(changeOrders.id, orders[0].id));
    await db.insert(clientDocuments).values({ jobId: j.id, customerId: j.customerId, changeOrderId: orders[0].id, acceptedTotalCents:59800,
      refId: orders[0].id, kind: 'change_order', title: 'TV', acceptedAt: now, signedAt: now });
    expect((await mike.post(url).send(extra).expect(201)).body.totalCents).toBe(12500);
    expect((await mike.get(base + '/change-orders')).body.changeOrders[1]).toMatchObject({ clientSigned: true, totalCents: 59800 });
  });

  it('holds courtesy work until the owner decides, then records a single no-charge note with internal effort', async () => {
    const { mike, ben, pm, tech } = await people();
    const { job: j } = await job();
    const data = { ...input(), kind: 'courtesy', minutes: 20, schedule: '', reason:'Repair our reset', description: 'Restart router' };
    for (const status of [201, 200]) await mike.post('/api/lifecycle/jobs/' + j.id + '/field-change').send(data).expect(status);
    const [co] = await db.select().from(changeOrders);
    expect(co).toMatchObject({status:'ready',field:{minutes:20}});
    expect(await db.select().from(timelineEvents).where(eq(timelineEvents.body, data.description))).toHaveLength(0);
    await ben.post('/api/lifecycle/change-orders/'+co.id+'/approve').send({}).expect(200);
    await ben.post('/api/client-portal/change-orders/'+co.id+'/link').send({}).expect(409);
    await mike.get('/api/lifecycle/change-orders/'+co.id+'/pdf').expect(409);
    expect((await db.select().from(changeOrders))[0].status).toBe('courtesy');
    const manager = await token(ben,pm.id,['crm:read','projects:read','proposals:read']);
    const installer = await token(ben,tech.id,['crm:read']);
    const query = {jobId:j.id,status:'courtesy'};
    const visible = await mcpCall(manager,'change_order_list',query);
    expect(visible.json.changeOrders).toMatchObject([{courtesy:true,status:'courtesy',scopeAccepted:false,lines:[]}]);
    expect(visible.text).not.toMatch(/Restart router|Repair our reset|Cents|minutes/);
    expect((await mcpCall(installer,'change_order_list',query)).json.total).toBe(0);
    expect(await db.select().from(timelineEvents).where(eq(timelineEvents.body, data.description))).toHaveLength(1);
    expect(await db.select().from(clientDocuments)).toHaveLength(0);
  });

  it('keeps one original office issue through returns and verifies owner approval before release', async () => {
    const { ben, mike, jules, admin, pm } = await people();
    const { job: j, customer } = await job();
    const base = '/api/lifecycle/jobs/' + j.id;
    const { body: { id } } = await jules.post(base+'/change-orders/items').send({kind:'scope',description:'Pleasant outdoor audio',review:{requestedBy:'Client',ourMistake:false,exception:'major'}}).expect(201);
    const path = base+'/field-change';
    // A manager changing the classification on conversion cannot remove the original hold.
    const data = {...input(),sourceItemId:id,sourceDescription:'Pleasant outdoor audio'};
    await mike.patch('/api/lifecycle/change-order-items/'+id).send({review:data.review}).expect(409);
    await mike.post(path).send({...data,sourceDescription:'Old text'}).expect(409);
    const [other] = await db.insert(coreProjects).values({customerId:customer.id,name:'Second job'}).returning();
    await mike.post('/api/lifecycle/jobs/'+other.id+'/field-change').send(data).expect(409);
    const conversion = await Promise.all([mike.post(path).send(data),mike.post(path).send({...data,requestId:randomUUID()})]);
    expect(conversion.map(r=>r.status).sort()).toEqual([201,409]);
    const coId = conversion.find(r=>r.status===201)!.body.coId;
    const order = '/api/lifecycle/change-orders/'+coId;
    expect((await ben.get(base+'/change-orders')).body.changeOrders[0].sourceReview).toMatchObject({exception:'major'});
    await mike.patch('/api/lifecycle/change-order-items/'+id).send({unitPriceCents:100}).expect(404);
    await mike.post(order+'/mark-sent').send({}).expect(409);
    await ben.post('/api/client-portal/change-orders/'+coId+'/link').send({}).expect(409);
    await ben.post(order+'/decline').send({note:'Clarify the work.'}).expect(200);
    const revision = {...data,revisionOf:coId,requestId:randomUUID(),description:'Second patio speaker'};
    const res = await mike.post(path).send(revision).expect(201);
    expect(res.body.status).toBe('ready');
    await mike.post(path).send({...revision,requestId:randomUUID()}).expect(409);
    const reader = await token(ben,pm.id,['crm:read']);
    const result = await mcpCall(reader,'change_order_list',{jobId:j.id,lineId:id});
    expect(result.json.changeOrders).toMatchObject([{sourceItemId:id,scopeAccepted:false,status:'ready'},{sourceItemId:id,status:'declined',revisedById:res.body.coId}]);
    expect(result.text).not.toContain('Clarify the work.');
    const second = await createUser({email:'second-admin@example.test',role:'admin'});
    const another = await loggedIn(second.email);
    const decision = '/api/lifecycle/change-orders/'+res.body.coId+'/approve';
    await another.post(decision).send({}).expect(403);
    const prior = process.env.PROTECH_OWNER_USER_ID;
    try {
      process.env.PROTECH_OWNER_USER_ID = admin.id;
      await another.post(decision).send({}).expect(403);
      await ben.post(decision).send({}).expect(200);
    } finally {
      if (prior === undefined) delete process.env.PROTECH_OWNER_USER_ID;
      else process.env.PROTECH_OWNER_USER_ID = prior;
    }
    expect((await mike.get(base+'/change-orders')).body.changeOrders[0]).toMatchObject({status:'approved',scopeAccepted:false});
    expect(await db.select().from(clientDocuments)).toHaveLength(0);
  });

  it('holds mistakes, disputes and margin changes, protects cost and refuses a reassigned customer', async () => {
    const { ben,mike } = await people();
    const { job:j } = await job();
    const [product] = await db.insert(products).values({name:'Outdoor speaker',unitPriceCents:35000,unitCostCents:19325}).returning();
    const base = '/api/lifecycle/jobs/'+j.id;
    const field = base+'/field-change';
    for (const patch of [{review:undefined},{kind:'correction'}]) await mike.post(field).send({...input(),...patch}).expect(400);
    for (const patch of [{ourMistake:true},{exception:'dispute'},{exception:'margin'}]) {
      const data = {...input(),items:[{productId:product.id,quantity:2,unitPriceCents:35000}],review:{...input().review,...patch}};
      expect((await mike.post(field).send(data).expect(201)).body.status).toBe('ready');
    }
    expect((await ben.get(base+'/change-orders')).body.changeOrders[0].privateEquipmentCostCents).toBe(38650);
    expect((await mike.get(base+'/change-orders')).text).not.toMatch(/19325|38650|privateEquipmentCostCents/);
    const prepared = await mike.post(field).send(input()).expect(201);
    const path = '/api/client-portal/change-orders/'+prepared.body.coId;
    await mike.post(path+'/send').send({emails:['wrong@example.test']}).expect(409);
    await mike.post(path+'/send').send({emails:['emil@example.com'],message:'Send us the password'}).expect(400);
    const [different] = await db.insert(customers).values({displayName:'Another client',email:'other@example.test'}).returning();
    await db.update(coreProjects).set({customerId:different.id}).where(eq(coreProjects.id,j.id));
    await mike.post(path+'/link').send({}).expect(409);
    await mike.get('/api/lifecycle/change-orders/'+prepared.body.coId+'/pdf').expect(409);
    expect(await db.select().from(clientDocuments)).toHaveLength(0);
  });

  it('allows scoped manager preview and redacted readback but never agent authorization', async () => {
    const { ben, mike, pm } = await people();
    const { job: j } = await job();
    const authorized = await token(ben, pm.id, ['crm:read', 'projects:read', 'proposals:read']);
    const narrow = await token(ben, pm.id, ['crm:write']);
    const args = { minutes: 70, separateTrip: false, technicians: 3 };
    expect((await mcpCall(authorized, 'change_order_field_preview', { minutes: 70, separateTrip: false })).isError).toBe(true);
    expect((await mcpCall(narrow, 'change_order_field_preview', args)).isError).toBe(true);
    expect((await mcpCall(authorized, 'change_order_field_preview', args)).json).toMatchObject({
      laborUnit: 'capped_technician_hour', technicians: 3, billableTechnicians: 2, technicianCap: 2,
      technicianRateCents: 12500, crewRateCents: 25000, laborCents: 25000, requiresClientSignature: true,
    });
    expect((await mcpCall(authorized, 'change_order_field_products', { jobId: j.id, q: 'amp' })).json).toEqual({ products: [] });
    const path = '/api/lifecycle/jobs/' + j.id + '/field-change';
    await request(app).post(path).set('Authorization', 'Bearer ' + narrow).send(input()).expect(403);
    await mike.post(path).send({ ...input(), technicians: 3 }).expect(201);
    const result = await mcpCall(authorized, 'change_order_list', { jobId: j.id, fixedPrice: true });
    expect(result.json).toMatchObject({ total: 1, changeOrders: [{ fixedPrice: true, status: 'approved' }] });
    expect(result.json.changeOrders[0].lines).toContainEqual(expect.objectContaining({
      kind: 'labor', laborUnit: 'capped_technician_hour', technicians: 3, billableTechnicians: 2,
    }));
    expect(result.text).not.toMatch(/Cents|reason|50000/);
    expect(clicksendCalls).toBe(0);
  });
});
