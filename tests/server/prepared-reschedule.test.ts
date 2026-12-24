import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterEach, expect, it, vi } from 'vitest';
import {
  auditLog,
  jobLifecycle,
  clientComms,
  customers,
  jobFlags,
  notifications,
  projects,
  purchaseOrderEvents,
  purchaseOrderLines,
  purchaseOrders,
  purchaseRequests,
} from '@shared/schema';
import { custody, custodyEvents, requirements } from '@shared/schema/fulfillment';
import { featureSettings, items, projects as lists } from '@shared/schema/projects';
import type { FieldBoard } from '@shared/field-visits';
import { dispatchComms, reconcileComms } from '../../server/lifecycle/comms';
import { addDays, localDate, prettyDate } from '../../server/lifecycle/store';
import { setEmailSender } from '../../server/platform/email';
import { checkInstallDateMoves, refreshAllShortages } from '../../server/purchasing/watch';
import { upcomingInstalls } from '../../server/automations/timing';
import { jobsBetween } from '../../server/today/sources';
import { createUser, db, loggedIn, resetDb } from './helpers';

afterEach(() => {
  setEmailSender(undefined);
  vi.unstubAllEnvs();
});

async function scheduledJob() {
  await resetDb();
  const owner = await createUser({ email: 'owner@example.test', role: 'admin' });
  const pm = await createUser({ email: 'manager@example.test', role: 'project_manager' });
  const technician = await createUser({ email: 'installer@example.test', role: 'technician' });
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner.id);
  const office = await loggedIn(owner.email);
  const manager = await loggedIn(pm.email);
  const crew = await loggedIn(technician.email);
  const [client] = await db
    .insert(customers)
    .values({ displayName: 'Test Client', email: 'client@example.test' })
    .returning();
  const [job] = await db
    .insert(projects)
    .values({ name: 'Kitchen audio', customerId: client!.id, dtoolsStage: 'Accepted' })
    .returning();
  const jobId = job!.id;
  const start = addDays(localDate(), 35);
  const moved = addDays(start, 14);
  const [list] = await db
    .insert(lists)
    .values({ name: 'Kitchen equipment', coreProjectId: jobId, projectDate: addDays(start, -6) })
    .returning();
  const projectId = list!.id;
  await db
    .insert(jobFlags)
    .values({ projectId, coreProjectId: jobId, lastInstallDate: addDays(start, -6), depositClearedAt: new Date() });
  const [item] = await db
    .insert(items)
    .values({
      projectId,
      itemName: 'Panel speaker',
      modelPartSku: 'S-11',
      location: 'Kitchen',
      qtyRequired: 1,
      vendor: 'B&H',
      costPerUnit: '100.00',
    })
    .returning();
  const itemId = item!.id;
  const base = '/api/lifecycle/jobs/' + jobId;
  const schedule = (installStart: string) =>
    manager
      .put(base + '/schedule')
      .send({ installStart, crewUserIds: [technician.id] })
      .expect(200);
  await schedule(start);
  const settings = (await office.get('/api/lifecycle/settings').expect(200)).body.comms;
  settings.fromEmail = 'office@example.test';
  settings.kinds.scheduling.enabled = true;
  await office.put('/api/lifecycle/settings/comms').send(settings).expect(200);
  const board = async (): Promise<FieldBoard> => (await manager.get(base + '/visits').expect(200)).body;
  async function plan(visitDate: string, roomName = 'Kitchen', selected = itemId, quantity = 1) {
    const { rooms, visits } = await board();
    const room = rooms.find((r) => r.room === roomName)!;
    const current = visits.find((v) => v.room === roomName);
    return manager
      .post(base + '/visits/plan')
      .send({
        requestId: randomUUID(),
        visitId: current?.id,
        expectedVersion: current?.version,
        roomKey: room.key,
        fingerprint: room.fingerprint,
        phase: 'install',
        visitDate,
        crewUserIds: [technician.id],
        goal: 'Install the speaker',
        leaveWhen: 'Confirm playback with the client',
        materials: [{ itemId: selected, quantity }],
      })
      .expect(200);
  }
  await db.insert(featureSettings).values({ id: 'inventory_app', enabled: true });
  async function allocate(visitId?: string, room = 'Kitchen', selected = itemId) {
    const [roomPlan] = await db.select().from(requirements).where(eq(requirements.itemId, selected));
    await office
      .post('/api/inventory/staging')
      .send({
        eventId: randomUUID(),
        change: {
          action: 'plan',
          existing: roomPlan && { requirementId: roomPlan.id, revision: roomPlan.revision },
          itemId: selected,
          room,
          phase: 'install',
          visitId,
          quantity: 1,
          benchRequired: false,
          leadDays: 16,
          shippingDays: 3,
          testDays: 2,
          stagingDays: 1,
          eta: addDays(start, -2),
          returnDays: 7,
          courier: null,
        },
      })
      .expect(200);
  }
  const sync = async () => (await office.get('/api/purchasing/to-order/' + projectId).expect(200)).body.requests;
  const prepare = async (requestId: string) =>
    (
      await office
        .post('/api/purchasing/orders/prepare')
        .send({ requestIds: [requestId] })
        .expect(201)
    ).body.orders[0];
  const ready = async () =>
    (await office.post('/api/agent/tools/purchasing_orders_ready').send({}).expect(200)).body.result.orders;
  return {
    jobId, customerId: client!.id,
    projectId,
    itemId,
    start,
    moved,
    base,
    office,
    manager,
    crew,
    schedule,
    plan,
    allocate,
    board,
    sync,
    prepare,
    ready,
  };
}

it.each(['room visit', 'job schedule'])(
  'holds the reviewed email and the one prepared order when its %s moves',
  async (mode) => {
    const submissions: { key: string; to: string; text: string }[] = [];
    setEmailSender({
      async send({ to, text }, key) {
        submissions.push({ key, to, text });
        return { ok: true, status: 200, id: 'fixture-delivery' };
      },
      async status(id) {
        return { ok: id === 'fixture-delivery', lastEvent: 'delivered' };
      },
    });
    const {
      jobId,
      projectId,
      itemId,
      start,
      moved,
      base,
      office,
      manager,
      crew,
      schedule,
      plan,
      allocate,
      sync,
      prepare,
      ready,
    } = await scheduledJob();
    const visitId = mode === 'room visit' ? (await plan(start)).body.visitId : undefined;
    await allocate(visitId);
    const requests = await sync();
    expect(requests).toMatchObject([{ quantity: 1, neededBy: addDays(start, -22) }]);
    const requestId = requests[0].id;
    const order = await prepare(requestId);
    expect(order).toMatchObject({ status: 'approved', installDate: start, orderBy: addDays(start, -22) });
    const orderId = order.id;
    expect(await ready()).toMatchObject([{ orderId }]);

    const due = new Date(Date.now() + 600_000);
    const path = base + '/comms';
    const draft = async (date: string) => {
      const { templates } = (await manager.get(path).expect(200)).body;
      const source = templates.find((t: { kind: string }) => t.kind === 'scheduling');
      const input = {
        requestId: randomUUID(),
        kind: source.kind,
        subject: source.subject,
        contextVersion: source.contextVersion,
        contactId: null,
        dueAt: due.toISOString(),
        body: 'Our kitchen speaker visit is scheduled for ' + prettyDate(date) + '.',
      };
      const create = async () =>
        (
          await manager
            .post('/api/agent/tools/job_communication_draft')
            .send({ jobId, ...input })
            .expect(200)
        ).body.result;
      const { id } = await create();
      expect(await create()).toEqual({ id, repeated: true });
      const row = (await manager.get(path).expect(200)).body.comms.find((r: { id: string }) => r.id === id);
      const review = (actor = office) => actor.post(path + '/' + id + '/review').send({ version: row.version });
      return { id, input, review };
    };
    const messages = async () =>
      (await manager.post('/api/agent/tools/job_communications').send({ jobId }).expect(200)).body.result;
    const prior = await draft(start);
    await prior.review(manager).expect(403);
    await prior.review().expect(200);
    expect(await messages()).toMatchObject([{ id: prior.id, reviewed: true, stale: false }]);
    await crew
      .put(base + '/schedule')
      .send({ installStart: moved })
      .expect(403);
    if (visitId) expect((await plan(moved)).body.visitId).toBe(visitId);
    else await schedule(moved);

    // Both workers must reject stale approvals even before anyone opens the updated order list.
    expect(await messages()).toMatchObject([{ id: prior.id, reviewed: false, stale: true, heldForReview: true }]);
    await manager
      .post(path + '/draft')
      .send({ ...prior.input, requestId: randomUUID() })
      .expect(409);
    await dispatchComms(db, due);
    expect(submissions).toEqual([]);
    expect(await messages()).toMatchObject([{ id: prior.id, status: 'superseded' }]);
    expect(await ready()).toEqual([]);
    const held = {
      checkoutHeld: true,
      statusLabel: 'Checkout on hold',
      installDate: moved,
      orderBy: addDays(moved, -22),
    };
    expect(
      (await manager.post('/api/agent/tools/purchasing_order_get').send({ orderId }).expect(200)).body.result,
    ).toMatchObject({ ...held, approvedTotal: null, lines: [{ expectedUnitPrice: null }] });
    expect((await office.get('/api/purchasing/orders/' + orderId).expect(200)).body).toMatchObject(held);
    expect((await manager.get('/api/purchasing/orders/' + orderId).expect(200)).body).toMatchObject({
      ...held,
      approvedTotalCents: null,
      lines: [{ unitCostCents: null, priceHidden: true }],
    });
    await crew.get('/api/purchasing/orders/' + orderId).expect(403);
    await office.post('/api/agent/tools/purchasing_order_claim').send({ orderId }).expect(409);

    // The PM save has already updated the order, before the daily worker or board refresh.
    expect(await db.select().from(purchaseOrders)).toMatchObject([
      { id: orderId, installDate: moved, orderBy: addDays(moved, -22), dateMovedAt: expect.any(Date) },
    ]);
    expect(await db.select().from(lists)).toMatchObject([{ projectDate: addDays(start, -6) }]);
    expect(await checkInstallDateMoves(db)).toEqual({ moved: 0, flaggedOrders: 0 });
    await refreshAllShortages(db);
    expect(await checkInstallDateMoves(db)).toEqual({ moved: 0, flaggedOrders: 0 });
    expect(await sync()).toEqual([]);
    const updated = (await office.post('/api/agent/tools/purchasing_order_get').send({ orderId }).expect(200)).body
      .result;
    expect(updated).toMatchObject({ orderId, installDate: moved, orderBy: addDays(moved, -22), claim: null });
    expect(
      await db.select().from(purchaseOrderEvents).where(eq(purchaseOrderEvents.kind, 'window_changed')),
    ).toMatchObject([{ orderId }]);
    const alerts = await db.select().from(notifications).where(eq(notifications.kind, 'install_date_moved'));
    expect(alerts).toHaveLength(2);
    expect(new Set(alerts.map((n) => n.userId)).size).toBe(2);
    expect(alerts.every((n) => n.url === '/purchasing/orders/' + orderId)).toBe(true);
    expect(
      (await office.get('/api/inventory/staging').query({ projectId }).expect(200)).body.items[0].rooms[0].returnRisk,
    ).toBe(true);
    const recheck = await office
      .post('/api/purchasing/review/orders/' + orderId + '/recheck')
      .send({})
      .expect(200);
    expect(recheck.body.status).toBe('needs_approval');
    expect(await ready()).toEqual([]);
    const approval = '/api/purchasing/orders/' + orderId + '/approve';
    await manager.post(approval).send({}).expect(403);
    await office.post(approval).send({}).expect(200);
    expect(await ready()).toMatchObject([{ orderId, installDate: moved }]);

    const replacement = await draft(moved);
    expect(replacement.id).not.toBe(prior.id);
    await prior.review().expect(409);
    await dispatchComms(db, due);
    expect(submissions).toEqual([]);
    await replacement.review().expect(200);
    await Promise.all([dispatchComms(db, due), dispatchComms(db, due)]);
    await reconcileComms(db, due);
    await dispatchComms(db, due);
    expect(submissions).toEqual([
      { key: 'lifecycle-comm-' + replacement.id, to: 'client@example.test', text: replacement.input.body },
    ]);
    expect(await db.select().from(clientComms).where(eq(clientComms.status, 'delivered'))).toMatchObject([
      { jobId, id: replacement.id },
    ]);
    expect(await db.select().from(purchaseOrders)).toMatchObject([{ id: orderId, status: 'approved', placedAt: null }]);
    expect(await db.select().from(purchaseRequests)).toMatchObject([
      { id: requestId, orderId, status: 'on_order', projectItemId: itemId },
    ]);
    expect(await db.select().from(purchaseOrderLines)).toMatchObject([
      { orderId, requestId, projectItemId: itemId, quantity: 1 },
    ]);
  },
);

it.each(['linked', 'room-matched', 'automatic'])(
  'holds a cancelled %s visit without inheriting the job date or disturbing another visit on the same list',
  async (selection) => {
    const f = await scheduledJob();
    const [extra] = await db
      .insert(items)
      .values({
        projectId: f.projectId,
        itemName: 'Study speaker',
        modelPartSku: 'S-12',
        location: 'Study',
        qtyRequired: 1,
        vendor: 'B&H',
        costPerUnit: '100.00',
      })
      .returning();
    const kitchen = (await f.plan(f.start)).body.visitId;
    const studyDay = addDays(f.start, 2);
    const study = (await f.plan(studyDay, 'Study', extra!.id)).body.visitId;
    if (selection !== 'automatic') await f.allocate(selection === 'linked' ? kitchen : undefined);
    await f.allocate(study, 'Study', extra!.id);
    const rows = await f.sync();
    const prepare = (item: string) =>
      f.prepare(rows.find((r: { projectItemId: string }) => r.projectItemId === item).id);
    const a = await prepare(f.itemId);
    const b = await prepare(extra!.id);
    expect(await f.ready()).toHaveLength(2);
    await f.schedule(f.moved);
    await db
      .update(lists)
      .set({ projectDate: addDays(f.start, 1) })
      .where(eq(lists.id, f.projectId));
    expect(await checkInstallDateMoves(db)).toEqual({ moved: 0, flaggedOrders: 0 });
    expect(await db.select().from(notifications).where(eq(notifications.kind, 'install_date_moved'))).toEqual([]);
    expect(await f.ready()).toHaveLength(2);
    const current = (await f.board()).visits.find((v) => v.id === kitchen)!;
    await f.manager
      .post(f.base + '/visits/cancel')
      .send({
        requestId: randomUUID(),
        expectedVersion: current.version,
        visitId: kitchen,
        reason: 'Installation postponed by the builder.',
      })
      .expect(200);
    await f.office.post('/api/agent/tools/purchasing_order_claim').send({ orderId: a.id }).expect(409);
    expect(await refreshAllShortages(db)).toBe(0);
    expect(await f.ready()).toMatchObject([{ orderId: b.id, installDate: studyDay, orderBy: addDays(studyDay, -22) }]);
    expect(await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, a.id))).toMatchObject([
      { installDate: null, orderBy: null, dateMovedAt: expect.any(Date) },
    ]);
    expect(
      await db.select().from(purchaseOrderEvents).where(eq(purchaseOrderEvents.kind, 'window_changed')),
    ).toMatchObject([{ orderId: a.id }]);
    await f.office
      .post('/api/purchasing/review/orders/' + a.id + '/recheck')
      .send({})
      .expect(409);
    expect(await db.select().from(purchaseOrders)).toHaveLength(2);
  },
);

it('does not revive a removed date from the materials list, including after a crew-only edit or a claimed cart', async () => {
  const f = await scheduledJob();
  const order = await f.prepare((await f.sync())[0].id);
  const orderId = order.id;
  const [line] = await db.select().from(purchaseOrderLines);
  const checkout = async () =>
    (
      await f.office
        .post('/api/agent/tools/purchasing_order_check_checkout')
        .send({
          orderId,
          vendor: 'B&H',
          shipMethod: 'Standard shipping',
          taxCents: 0,
          shippingCents: 0,
          totalCents: 10000,
          lines: [{ lineId: line!.id, partNumber: 'S-11', name: 'Panel speaker', quantity: 1, unitPriceCents: 10000 }],
        })
        .expect(200)
    ).body.result;
  await f.office.post('/api/agent/tools/purchasing_order_claim').send({ orderId }).expect(200);
  expect((await checkout()).matches).toBe(true);
  await f.manager
    .put(f.base + '/schedule')
    .send({ installStart: null })
    .expect(200);
  await f.manager
    .put(f.base + '/schedule')
    .send({ crewUserIds: [] })
    .expect(200);
  expect(await checkout()).toMatchObject({
    matches: false,
    holds: expect.arrayContaining([expect.stringMatching(/new installation date/)]),
  });
  await f.office.post('/api/agent/tools/purchasing_order_claim').send({ orderId }).expect(409);
  expect(await checkInstallDateMoves(db)).toEqual({ moved: 0, flaggedOrders: 0 });
  await refreshAllShortages(db);
  expect(await db.select().from(purchaseOrders)).toMatchObject([
    { id: orderId, installDate: null, orderBy: null, status: 'claimed', placedAt: null },
  ]);
  expect(await db.select().from(lists)).toMatchObject([{ projectDate: addDays(f.start, -6) }]);
  await db.update(lists).set({ projectDate: f.start }).where(eq(lists.id, f.projectId));
  expect(await checkInstallDateMoves(db)).toEqual({ moved: 0, flaggedOrders: 0 });
  expect(await db.select().from(purchaseOrders)).toMatchObject([{ installDate: null, orderBy: null }]);
  expect(await jobsBetween(db, f.start, f.moved)).toEqual([]);
  expect(await upcomingInstalls(db, localDate(), 60)).toEqual([]);
  await f.schedule(f.moved);
  expect(await jobsBetween(db, f.start, f.moved)).toMatchObject([{ jobId: f.jobId, date: f.moved }]);
  expect(await upcomingInstalls(db, localDate(), 60)).toMatchObject([{ id: f.jobId, installDate: f.moved }]);
  expect(await f.ready()).toEqual([]);
});

it('retains legacy list dates unless the prior audit explicitly recorded removal of a scheduled date', async () => {
  await resetDb();
  const day = addDays(localDate(), 40);
  const [clear, crew, partial, rescheduled] = await db
    .insert(projects)
    .values(['Clear', 'Crew', 'Partial', 'New start'].map((name) => ({ name, dtoolsStage: 'Accepted' })))
    .returning();
  const jobs = [clear!, crew!, partial!, rescheduled!];
  const materials = await db
    .insert(lists)
    .values(jobs.map((job) => ({ coreProjectId: job.id, name: job.name, projectDate: day })))
    .returning();
  // Existing cursors may still have the old PM date when upgrading. Keep
  // real list-only movements available to the regular purchasing worker.
  const old = addDays(day, -3);
  const historical = await db
    .insert(jobFlags)
    .values(
      materials.map((list) => ({
        projectId: list.id,
        coreProjectId: list.coreProjectId,
        lastInstallDate: old,
        previousInstallDate: addDays(old, -7),
        depositClearedAt: new Date(),
        depositClearedByName: 'Accounts',
      })),
    )
    .returning();
  await db
    .insert(jobLifecycle)
    .values(jobs.map((job) => ({ jobId: job.id, installStart: job === rescheduled ? addDays(day, 4) : null })));
  await db.insert(auditLog).values(
    jobs.map((job) => ({
      entityId: job.id,
      entity: 'job',
      module: 'crm',
      action: 'job.schedule_updated',
      actorKind: 'user',
      before: { installStart: job === crew ? null : day },
      after: job === partial ? { crew: [] } : { installStart: null },
    })),
  );
  const [, backfill, cursors] = readFileSync('migrations/0104_install_date_clear.sql', 'utf8').split(
    '--> statement-breakpoint',
  );
  await db.execute(sql.raw(backfill!));
  await db.execute(sql.raw(cursors!));
  const repaired = await db.select().from(jobFlags);
  for (const original of historical) {
    const managed = original.coreProjectId === clear!.id || original.coreProjectId === rescheduled!.id;
    expect(repaired.find((f) => f.projectId === original.projectId)).toEqual({
      ...original,
      lastInstallDate: managed ? day : old,
    });
  }
  expect(await db.select().from(jobLifecycle).where(eq(jobLifecycle.installDateCleared, true))).toMatchObject([
    { jobId: clear!.id },
  ]);
  const dates = await upcomingInstalls(db, localDate(), 60);
  expect(dates).toHaveLength(3);
  expect(dates).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: crew!.id, installDate: day }),
      expect.objectContaining({ id: partial!.id, installDate: day }),
      expect.objectContaining({ id: rescheduled!.id, installDate: addDays(day, 4) }),
    ]),
  );
});

it('preserves the source date and receipts when flags are added after scheduling and legacy jobs still move independently', async () => {
  const f = await scheduledJob();
  const source = addDays(f.start, -8);
  const [legacy] = await db.insert(projects).values({ name: 'Older job', dtoolsStage: 'Accepted' }).returning();
  const [managedList, legacyList] = await db
    .insert(lists)
    .values([
      { name: 'Second list', coreProjectId: f.jobId, projectDate: source },
      { name: 'List only', coreProjectId: legacy!.id, projectDate: source },
    ])
    .returning();
  const clearDeposit = (id: string) =>
    f.office
      .post('/api/purchasing/jobs/' + id + '/flags')
      .send({ depositCleared: true, expectedCoreProjectId: id === managedList!.id ? f.jobId : legacy!.id, expectedCustomerId: id === managedList!.id ? f.customerId : null })
      .expect(200);
  await clearDeposit(managedList!.id);
  await clearDeposit(legacyList!.id);
  const [flag] = await db.select().from(jobFlags).where(eq(jobFlags.projectId, managedList!.id));
  expect(flag).toMatchObject({ lastInstallDate: source, depositClearedAt: expect.any(Date) });
  const details = {
    vendor: 'B&H',
    poName: 'Audio',
    shipToLabel: 'Receiving',
    projectId: managedList!.id,
    coreProjectId: f.jobId,
    installDate: f.start,
    orderBy: addDays(f.start, -14),
  };
  const [receipt, open, older, second] = await db
    .insert(purchaseOrders)
    .values([
      {
        ...details,
        status: 'received',
        vendorOrderNumber: 'RECEIPT-123',
        placedAt: new Date(),
        placedTotalCents: 10000,
        confirmationText: 'Supplier confirmed receipt.',
      },
      { ...details, status: 'approved' },
      {
        ...details,
        status: 'approved',
        projectId: legacyList!.id,
        coreProjectId: legacy!.id,
        installDate: source,
        orderBy: addDays(source, -14),
      },
      { ...details, status: 'approved', projectId: f.projectId },
    ])
    .returning();
  expect(await checkInstallDateMoves(db)).toEqual({ moved: 0, flaggedOrders: 0 });
  await f.schedule(f.moved);
  const alerts = await db.select().from(notifications).where(eq(notifications.kind, 'install_date_moved'));
  expect(alerts).toHaveLength(2);
  expect(alerts.every((n) => n.url === '/purchasing/orders?flag=date_moved' && n.title.includes('2 orders'))).toBe(
    true,
  );
  const day = addDays(source, 3);
  await db.update(lists).set({ projectDate: day }).where(eq(lists.id, managedList!.id));
  await db.update(lists).set({ projectDate: day }).where(eq(lists.id, legacyList!.id));
  expect(await checkInstallDateMoves(db)).toEqual({ moved: 1, flaggedOrders: 1 });
  expect(await checkInstallDateMoves(db)).toEqual({ moved: 0, flaggedOrders: 0 });
  const orders = await db.select().from(purchaseOrders);
  expect(orders.find((o) => o.id === open!.id)).toMatchObject({ installDate: f.moved, orderBy: addDays(f.moved, -14) });
  expect(orders.find((o) => o.id === second!.id)).toMatchObject({
    installDate: f.moved,
    orderBy: addDays(f.moved, -14),
  });
  expect(orders.find((o) => o.id === older!.id)).toMatchObject({ installDate: day, dateMovedAt: expect.any(Date) });
  expect(orders.find((o) => o.id === receipt!.id)).toEqual(receipt);
  expect(await db.select().from(jobFlags).where(eq(jobFlags.projectId, managedList!.id))).toEqual([
    { ...flag, lastInstallDate: day },
  ]);
  expect(await db.select().from(lists).where(eq(lists.id, managedList!.id))).toMatchObject([{ projectDate: day }]);
});

it('projects the latest order-by date for a generated shortage without rewriting its saved request', async () => {
  const f = await scheduledJob();
  await f.allocate();
  const [source] = await f.sync();
  const queue = async () =>
    (await f.manager.post('/api/agent/tools/purchasing_queue').send({ projectId: f.projectId }).expect(200)).body.result
      .items;
  await f.schedule(f.moved);
  expect(await queue()).toMatchObject([
    { timing: { installDate: f.moved }, requests: [{ id: source.id, neededBy: addDays(f.moved, -22) }] },
  ]);
  await f.manager
    .put(f.base + '/schedule')
    .send({ installStart: null })
    .expect(200);
  expect(await queue()).toMatchObject([
    { timing: { installDate: null }, requests: [{ id: source.id, neededBy: null }] },
  ]);
  expect(await db.select().from(purchaseRequests)).toMatchObject([{ id: source.id, neededBy: addDays(f.start, -22) }]);
  expect(await db.select().from(purchaseOrders)).toEqual([]);
});

it('plans one matching room from a visit and keeps the same allocation across a move without handling stock', async () => {
  const f = await scheduledJob();
  const { visitId } = (await f.plan(f.start)).body;
  const staging = async () =>
    (await f.office.post('/api/agent/tools/inventory_staging').send({ projectId: f.projectId }).expect(200)).body.result
      .items[0];
  const first = await staging();
  expect(first).toMatchObject({
    unassigned: 0,
    rooms: [
      {
        autoAssigned: true,
        visitId,
        room: 'Kitchen',
        phase: 'install',
        quantity: 1,
        installDate: f.start,
        lots: [],
      },
    ],
  });
  await f.plan(f.moved);
  expect((await staging()).rooms).toMatchObject([{ id: first.rooms[0].id, installDate: f.moved, lots: [] }]);
  expect(await db.select().from(custody)).toEqual([]);
  expect(await db.select().from(custodyEvents)).toMatchObject([{ action: 'visit_plan' }]);
  const board = await f.board();
  const { key, fingerprint } = board.rooms[0]!;
  await f.manager
    .post(f.base + '/visits/plan')
    .send({
      requestId: randomUUID(),
      roomKey: key,
      fingerprint,
      phase: 'install',
      visitDate: f.start,
      crewUserIds: board.visits[0]!.crew.map((c) => c.id),
      goal: 'Check the speaker',
      leaveWhen: 'Confirm playback',
      materials: [{ itemId: f.itemId, quantity: 1 }],
    })
    .expect(200);
  expect((await staging()).rooms).toMatchObject([
    { id: first.rooms[0].id, hold: expect.stringMatching(/visit/i), installDate: null },
  ]);
  await f.allocate(visitId);
  expect((await staging()).rooms).toMatchObject([
    { id: first.rooms[0].id, autoAssigned: false, hold: null, installDate: f.moved },
  ]);
});

it('leaves partial quantities and prior manual splits to the warehouse', async () => {
  const f = await scheduledJob();
  await db.update(items).set({ qtyRequired: 2 }).where(eq(items.id, f.itemId));
  await f.plan(f.start);
  expect(await db.select().from(requirements)).toEqual([]);
  await f.allocate();
  const manual = await db.select().from(requirements);
  await f.plan(f.moved, 'Kitchen', f.itemId, 2);
  expect(await db.select().from(requirements)).toEqual(manual);
});
