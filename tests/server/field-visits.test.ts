import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fieldEvidence, fieldVisits, files, photos, projects, customers, properties, auditLog } from '@shared/schema';
import { projects as lists, items } from '@shared/schema/projects';
import { users as tcUsers, timeEntries } from '@shared/schema/timeclock';
import type { FieldBoard, VisitView } from '@shared/field-visits';
import { addDays, localDate } from '../../server/lifecycle/store';
import { syncProjectDirectory } from '../../server/timeclock/project-directory';
import { fieldProgress, visitQueue } from '../../server/lifecycle/visits';
import { visitSources, visitMaterials } from '../../server/lifecycle/visit-sources';
import { fieldCrewForDay, visitSchedule } from '../../server/lifecycle/visit-schedule';
import { lineReadiness } from '../../server/lifecycle/readiness';
import * as kickoff from '../../server/lifecycle/kickoff';
import * as fulfillment from '../../server/purchasing/fulfillment';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
});
afterEach(() => {
  vi.restoreAllMocks();
});
const today = localDate();
const counts = (room: string, phase: string, staged = 1, loaded = 1, installed = 0) => {
  const state = {
    required: 1,
    reserved: 1,
    received: staged,
    usable: staged,
    staged,
    loaded,
    installed,
    damaged: 0,
    pendingTest: 0,
    benchPassed: 0,
    hold: null as string | null,
    supplierStatus: null,
    eta: null as string | null,
    courier: null as { receiver: string; fallback: string; eta: string } | null,
  };
  return {
    ...state,
    inTransit: 0,
    rooms: [
      {
        ...state,
        room,
        phase,
        visitId: null as string | null,
        installVersion: null as string | null,
        unitVersion: null as string | null,
      },
    ],
  };
};

async function fixture() {
  const pm = await createUser({ role: 'project_manager', email: 'manager@visit.example', name: 'Field Manager' });
  const admin = await createUser({ role: 'admin', email: 'admin@visit.example', name: 'Office Admin' });
  const tech = await createUser({ role: 'technician', email: 'crew@visit.example', name: 'Crew Member' });
  const other = await createUser({ role: 'technician', email: 'other@visit.example', name: 'Another Crew' });
  const assistant = await createUser({ role: 'virtual_assistant', email: 'assistant@visit.example' });
  const manager = await loggedIn(pm.email),
    worker = await loggedIn(tech.email),
    office = await loggedIn(admin.email);
  const [client] = await db.insert(customers).values({ displayName: 'Example property' }).returning();
  const [first, second] = await db
    .insert(properties)
    .values([
      { customerId: client!.id, address1: 'Site One' },
      { customerId: client!.id, address1: 'Site Two' },
    ])
    .returning();
  const [job, otherJob] = await db
    .insert(projects)
    .values([
      { name: 'Visit checks', customerId: client!.id, propertyId: first!.id },
      { name: 'Other job', customerId: client!.id, propertyId: second!.id },
    ])
    .returning();
  const jobId = job!.id;
  const [list] = await db.insert(lists).values({ coreProjectId: jobId, name: 'Test room materials' }).returning();
  const [network, amp, tv] = await db
    .insert(items)
    .values([
      {
        projectId: list!.id,
        itemName: 'Switch',
        qtyRequired: 1,
        location: 'Utility',
        lastUpdatedStatus1: 'NextFab',
        costPerUnit: '662.72',
      },
      { projectId: list!.id, itemName: 'Amplifier', qtyRequired: 1, location: 'Theater', lastUpdatedStatus1: 'Van' },
      { projectId: list!.id, itemName: 'Screen', qtyRequired: 1, location: 'Utility', lastUpdatedStatus1: 'Ordered' },
    ])
    .returning();
  const room = (name: string, itemIds: string[]) => ({
    key: name,
    room: name,
    fingerprint: 'first',
    accepted: true,
    pmUserId: pm.id,
    blockers: [] as string[],
    lineIds: [],
    itemIds,
    tests: ['Change the source and verify sound', 'Verify independent volume'],
    promises: ['Playback in the selected room'],
    drawings: [{ name: 'Layout', href: '/layout/plan' }],
    instructions: ['Use the approved location.'],
  });
  const signed = {
    pmUserId: pm.id,
    version: 'issued',
    accepted: false,
    blockers: ['An unrelated room is open.'],
    rooms: [room('Utility', [network!.id, tv!.id]), room('Theater', [amp!.id])],
  };
  const physical = new Map([
    [network!.id, counts('Utility', 'install')],
    [amp!.id, counts('Theater', 'commissioning', 0, 0)],
    [tv!.id, counts('Utility', 'install', 0, 0)],
  ]);
  const theater = physical.get(amp!.id)!;
  theater.rooms[0]!.eta = addDays(today, 5);
  theater.rooms[0]!.courier = { receiver: 'Receiving lead', eta: addDays(today, 5), fallback: 'Hold for pickup' };
  const release = vi.spyOn(fulfillment, 'fulfillmentDeposit').mockResolvedValue(true);
  vi.spyOn(fulfillment, 'fulfillmentEvidence').mockImplementation(async () => physical);
  const pack = vi.spyOn(kickoff, 'kickoffProof').mockResolvedValue(signed);
  const base = '/api/lifecycle/jobs/' + jobId + '/visits';
  async function board(actor = manager): Promise<FieldBoard> {
    const result = await actor.get(base).expect(200);
    return result.body;
  }
  async function plan(key: string, overrides: Record<string, unknown> = {}) {
    const source = (await board()).rooms.find((r) => r.key === key)!;
    return {
      requestId: randomUUID(),
      roomKey: key,
      fingerprint: source.fingerprint,
      phase: 'install',
      visitDate: today,
      crewUserIds: [tech.id],
      goal: 'Complete the scheduled equipment work',
      leaveWhen: 'Test operation and clear the floor',
      materials: [{ itemId: key === 'Utility' ? network!.id : amp!.id, quantity: 1 }],
      ...overrides,
    };
  }
  async function create(key: string, overrides: Record<string, unknown> = {}) {
    const result = await manager
      .post(base + '/plan')
      .send(await plan(key, overrides))
      .expect(200);
    return result.body.visitId as string;
  }
  async function current(visitId: string, actor = manager) {
    return (await board(actor)).visits.find((v) => v.id === visitId)!;
  }
  async function check(
    visitId: string,
    checkId: string,
    overrides: Record<string, unknown> = {},
    actor = manager,
    status = 200,
  ) {
    const v = await current(visitId, actor);
    const input = {
      requestId: randomUUID(),
      visitId,
      expectedVersion: v.version,
      checkId,
      outcome: 'passed',
      note: 'Observed operation in the room.',
      ...overrides,
    };
    const result = await actor.post(base + '/check').send(input);
    expect(result.status, JSON.stringify(result.body)).toBe(status);
    return { result, input };
  }
  async function prepare(id: string) {
    await check(id, 'site');
    await check(id, 'crew');
    await check(id, 'dispatch');
  }
  async function media(jobRef = jobId, video = false) {
    const [file] = await db
      .insert(files)
      .values({
        filename: 'fixture',
        size: 1024,
        storageKey: randomUUID(),
        contentType: video ? 'video/mp4' : 'image/jpeg',
        sha256: 'synthetic',
        module: 'photos',
      })
      .returning();
    const [photo] = await db
      .insert(photos)
      .values({ takenAt: new Date(), jobId: jobRef, customerId: client!.id, source: 'app', originalFileId: file!.id })
      .returning();
    return photo!.id;
  }
  async function token(id: string, scopes: string[]) {
    const result = await office.post('/api/admin/tokens').send({ name: 'Field tests', userId: id, scopes }).expect(201);
    return result.body.token as string;
  }
  return {
    pm,
    admin,
    tech,
    other,
    assistant,
    manager,
    worker,
    office,
    jobId,
    otherJob: otherJob!.id,
    network: network!,
    amp: amp!,
    tv: tv!,
    signed,
    physical,
    release,
    pack,
    base,
    board,
    plan,
    create,
    current,
    check,
    prepare,
    media,
    token,
  };
}

describe('Room and visit controls', () => {
  it('protects the only stop covering a current PM release and honors later readiness and schedule changes', async () => {
    const f = await fixture();
    await db.update(projects).set({ dtoolsStage: 'Deposit Paid' });
    await syncProjectDirectory();
    const id = await f.create('Utility');
    await f.prepare(id);
    expect((await f.current(id)).dispatched).toBe(true);
    const endpoint = '/api/timeclock/dispatch';
    const workerId = (await f.worker.get('/api/timeclock/auth/me').expect(200)).body.id;
    const stop = { workerId, stopKey: 'first', projectId: f.jobId, action: 'schedule', arrival: '09:00',
      date: today, expectedRevision: 0, preview: false };
    const other = { ...stop, projectId: f.otherJob };
    const held = await f.office.post(endpoint).send(other).expect(409);
    expect(held.body.message).toContain('PM release');
    const another = await loggedIn(f.other.email);
    const otherId = (await another.get('/api/timeclock/auth/me').expect(200)).body.id;
    await f.office.post(endpoint).send({ ...other, workerId: otherId }).expect(200);
    await f.office.post(endpoint).send(stop).expect(200);
    const move = { ...other, expectedRevision: 1 };
    const cancel = { ...stop, expectedRevision: 1, action: 'cancel' };
    for (const input of [cancel, move, { ...stop, expectedRevision: 1, date: addDays(today, 1) }]) {
      for (const preview of [true, false]) {
        const refusal = await f.office.post(endpoint).send({ ...input, preview }).expect(409);
        expect(refusal.body.message).toContain('last stop');
      }
    }
    expect((await f.worker.get(endpoint)).body.stops[0].revision).toBe(1);
    f.release.mockResolvedValue(false);
    expect((await f.current(id)).dispatched).toBe(false);
    await f.office.post(endpoint).send({ ...move, preview: true }).expect(200);
    f.release.mockResolvedValue(true);
    await f.office.post(endpoint).send(move).expect(409);
    await db.update(fieldVisits).set({ scheduleRevision: randomUUID() }).where(eq(fieldVisits.id, id));
    expect((await f.current(id)).dispatched).toBe(false);
    await f.office.post(endpoint).send(move).expect(200);
  });

  it('separates counted quantities from location, legacy flags, received stock and pending tests', () => {
    expect(lineReadiness({ qty_required: 4, status: 'Locker', in_bin_ready: 'Yes', qty_staged: 1 })).toMatchObject({
      onHand: 1,
      staged: false,
      short: 3,
      ready: false,
    });
    const proof = counts('Room', 'install');
    proof.required = 4;
    proof.received = 4;
    proof.pendingTest = 2;
    expect(lineReadiness({ qty_required: 4, status: 'Van', qty_staged: 4, installed: 'Yes' }, proof)).toMatchObject({
      onHand: 1,
      short: 3,
      ready: false,
    });
  });
  it('allows only the cable pull while a TV in the same room awaits delivery', async () => {
    const f = await fixture();
    const [cable] = await db
      .insert(items)
      .values({
        projectId: f.network.projectId,
        itemName: 'HDMI cable',
        qtyRequired: 1,
        location: 'Utility',
      })
      .returning();
    await db.update(items).set({ itemName: 'Future TV' }).where(eq(items.id, f.tv.id));
    f.signed.rooms[0]!.itemIds.push(cable!.id);
    f.physical.set(cable!.id, counts('Utility', 'prewire'));
    const due = addDays(today, 8);
    f.physical.get(f.tv.id)!.rooms[0]!.eta = due;
    const rough = await f.create('Utility', {
      phase: 'prewire',
      materials: [{ itemId: cable!.id, quantity: 1 }],
      points: ['Behind the TV'],
    });
    const tv = { phase: 'install', materials: [{ itemId: f.tv.id, quantity: 1 }] };
    const display = await f.create('Utility', tv);
    await f.prepare(rough);
    await f.check(display, 'site');
    await f.check(display, 'crew');
    await f.check(display, 'dispatch', {}, f.manager, 409);
    const pending = await f.current(display);
    expect(pending.materials).toMatchObject([{ name: 'Future TV', usable: 0, eta: due }]);
    expect(pending.dispatched).toBe(false);
    await f.check(rough, 'ack-' + f.tech.id, {}, f.worker);
    await f.check(rough, 'work', {}, f.worker);
    expect(await f.current(rough)).toMatchObject({ dispatched: true, materials: [{ name: 'HDMI cable' }] });
    const daily = async () => {
      const { body } = await f.worker.get('/api/today').expect(200);
      return body.cards
        .find((c: { id: string }) => c.id === 'jobs-today')
        .items.find((i: { id: string }) => i.id === 'equipment-' + f.jobId);
    };
    expect(await daily()).toMatchObject({ subtitle: '1 item not staged yet', tone: 'attention' });
    await f.manager
      .post(f.base + '/plan')
      .send(
        await f.plan('Utility', {
          ...tv,
          visitId: display,
          expectedVersion: pending.version,
          visitDate: due,
        }),
      )
      .expect(200);
    expect(await daily()).toMatchObject({ subtitle: 'Equipment staged', tone: 'good' });
    expect((await f.current(display)).dispatched).toBe(false);
  });

  it('requires a tested rack, PM dispatch and actual site commissioning on a retrofit without open-wall checks', async () => {
    const f = await fixture();
    const room = f.signed.rooms[0]!;
    room.itemIds = [f.network.id];
    room.drawings.push({ name: 'Rack wiring', href: '/rack-builder/racks/' + randomUUID() });
    room.tests = ['Switch the rack source and confirm the screen responds'];
    f.signed.rooms.pop();
    const inventory = f.physical.get(f.network.id)!;
    const lot = inventory.rooms[0]!;
    lot.unitVersion = 'first lot';
    lot.pendingTest = 1;
    const id = await f.create('Utility', { commission: true });
    const plan = await f.current(id);
    expect(plan.checks.map((c) => c.id)).toContain('rack-bench');
    expect(plan.checks.some((c) => ['walk', 'placement', 'conceal', 'length', 'identity'].includes(c.id))).toBe(false);
    await f.check(id, 'site');
    await f.check(id, 'crew');
    await f.check(id, 'rack-bench', {}, f.manager, 409);
    await f.check(id, 'dispatch', {}, f.manager, 409);
    lot.pendingTest = 0;
    await f.check(id, 'dispatch', {}, f.manager, 409);
    await f.check(id, 'rack-bench', {}, f.worker, 403);
    await f.check(id, 'rack-bench', { note: 'Verified the rack source and uplink under load.' });
    await f.check(id, 'work', {}, f.manager, 409);
    await f.check(id, 'dispatch');
    expect((await f.current(id)).dispatched).toBe(true);
    lot.unitVersion = 'replacement lot';
    expect((await f.current(id)).dispatched).toBe(false);
    await f.check(id, 'rack-bench', { note: 'Retested the rack with its replacement switch.' });
    await f.check(id, 'dispatch');
    await f.check(id, 'work');
    await f.check(id, 'room-photo', { photos: [await f.media()] });
    await f.check(id, 'feature-0', {}, f.manager, 409);
    inventory.installed = lot.installed = 1;
    lot.installVersion = 'replacement lot';
    await f.check(id, 'qc', {}, f.manager, 409);
    expect((await fieldProgress(db, f.jobId))?.commissioned).toBe(false);
    await f.check(id, 'feature-0');
    await f.check(id, 'qc');
    expect((await fieldProgress(db, f.jobId))?.commissioned).toBe(true);
    lot.unitVersion = 'changed configuration';
    expect(await f.current(id)).toMatchObject({ dispatched: false, approved: false, done: false });
  });

  it('honors the current warehouse rack proof and keeps the same checks behind a narrow read token', async () => {
    const f = await fixture();
    f.signed.rooms[0]!.drawings.push({ name: 'Rack', href: '/rack-builder/racks/' + randomUUID() });
    const lot = f.physical.get(f.network.id)!.rooms[0]!;
    lot.unitVersion = 'bench tested unit';
    lot.benchPassed = 1;
    const id = await f.create('Utility');
    expect((await f.current(id)).checks.some((c) => c.id === 'rack-bench')).toBe(false);
    await f.prepare(id);
    lot.unitVersion = 'another tested replacement';
    expect((await f.current(id)).dispatched).toBe(false);
    await f.check(id, 'dispatch');
    lot.benchPassed = 0;
    lot.unitVersion = 'untested replacement';
    const token = await f.token(f.tech.id, ['projects:read', 'crm:read']);
    const response = await request(app)
      .post('/api/agent/tools/job_field_visits')
      .set('Authorization', 'Bearer ' + token)
      .send({ jobId: f.jobId, visitId: id })
      .expect(200);
    const view: VisitView = response.body.result.visits[0];
    expect(view.drawings).toEqual([]);
    expect(view.dispatched).toBe(false);
    expect(view.checks.find((c) => c.id === 'rack-bench')).toMatchObject({ passed: false, canRecord: false });
  });

  it('saves partial proof at a late departure with a named return and leaves actual hours unchanged', async () => {
    const f = await fixture();
    const [person] = await db
      .insert(tcUsers)
      .values({
        username: 'field',
        firstName: 'Field',
        lastName: 'Crew',
        coreUserId: f.tech.id,
      })
      .returning();
    const [shift] = await db
      .insert(timeEntries)
      .values({
        userId: person!.id,
        clockInTime: new Date(today + 'T11:08:00Z'),
        clockOutTime: new Date(today + 'T23:43:00Z'),
        locationType: 'on-site',
        projectId: f.jobId,
        breakMinutes: 34,
      })
      .returning();
    const id = await f.create('Utility');
    await f.prepare(id);
    await f.check(id, 'ack-' + f.tech.id, {}, f.worker);
    await f.check(id, 'work', {}, f.worker);
    const photo = await f.media();
    const due = addDays(today, 1);
    const { input } = await f.check(
      id,
      'room-photo',
      {
        outcome: 'pending',
        ownerId: f.tech.id,
        dueDate: due,
        photos: [photo],
        note: 'Left after the last access window. Return for the final cable labels and photo.',
      },
      f.worker,
    );
    const repeated = await f.worker
      .post(f.base + '/check')
      .send(input)
      .expect(200);
    expect(repeated.body.repeated).toBe(true);
    const current = await f.current(id);
    expect(current).toMatchObject({ done: false, approved: false, next: { owner: { id: f.tech.id }, dueDate: due } });
    expect(current.history.filter((e) => e.checkId === 'room-photo')).toMatchObject([
      { outcome: 'pending', photos: [photo] },
    ]);
    expect(current.checks.find((c) => c.id === 'work')?.passed).toBe(true);
    await f.check(id, 'qc', {}, f.manager, 409);
    expect(await visitQueue(db, f.tech.id, false)).toMatchObject([
      { visitId: id, owner: f.tech.name, dueDate: due, action: expect.stringContaining('Return') },
    ]);
    expect(await db.select().from(timeEntries)).toEqual([shift]);
  });

  it('releases independent networking while the theater amplifier and a future display are late', async () => {
    const f = await fixture();
    const network = await f.create('Utility'),
      theater = await f.create('Theater', { phase: 'commissioning' });
    await f.prepare(network);
    await f.check(theater, 'site');
    await f.check(theater, 'crew');
    await f.check(theater, 'dispatch', {}, f.manager, 409);
    const pending = await f.current(theater);
    expect(pending.materials).toMatchObject([
      { name: 'Amplifier', usable: 0, installed: 0, eta: addDays(today, 5), courier: { fallback: 'Hold for pickup' } },
    ]);
    expect(pending.blockers.join(' ')).toContain('Amplifier');
    expect(await f.current(network)).toMatchObject({
      dispatched: true,
      blockers: [],
      materials: [{ name: 'Switch', loaded: 1 }],
    });
    f.physical.get(f.network.id)!.rooms[0]!.pendingTest = 1;
    expect((await f.current(network)).dispatched).toBe(false);
    f.physical.get(f.network.id)!.rooms[0]!.pendingTest = 0;
    f.release.mockResolvedValue(false);
    expect((await f.current(network)).dispatched).toBe(false);
    await f.check(network, 'work', {}, f.manager, 409);
    f.release.mockResolvedValue(true);
    f.signed.rooms[1]!.blockers.push('Drawing not approved.');
    expect((await f.current(network)).dispatched).toBe(true);
    expect(JSON.stringify(await f.board(f.worker))).not.toMatch(/662\.72|password|supplier cost|priceCents/i);
    expect(await fieldCrewForDay(db, today)).toEqual([{ jobId: f.jobId, crewUserIds: [f.tech.id] }]);
    const { body } = await f.manager.get('/api/lifecycle/jobs/' + f.jobId + '/readiness').expect(200);
    expect(body.lines.find((line: { id: string }) => line.id === f.amp.id)).toMatchObject({ ready: false, onHand: 0 });
  });
  it('keeps engineering holds scoped to known dependencies and rejects a whole-job count as room proof', async () => {
    const f = await fixture();
    const id = await f.create('Utility');
    const [visit] = await db.select().from(fieldVisits).where(eq(fieldVisits.id, id));
    const sources = await visitSources(db, f.jobId);
    const assess = () =>
      visitMaterials(
        visit!,
        sources.rooms.find((r) => r.key === visit!.roomKey),
        sources,
      );
    sources.tests.push(
      { title: 'Screen test', itemId: f.tv.id, room: 'Utility' },
      { title: 'Amplifier test', itemId: null, room: 'Theater' },
    );
    expect(assess().engineering).toEqual([]);
    sources.tests.push(
      { title: 'Switch test', itemId: f.network.id, room: null },
      { title: 'Unknown location', itemId: null, room: null },
    );
    expect(assess().engineering).toEqual([
      expect.stringContaining('Switch test'),
      expect.stringContaining('Unknown location'),
    ]);
    const counts = sources.evidence.get(f.network.id)!;
    counts.installed = 1;
    counts.rooms = [];
    expect(assess().lines).toMatchObject([{ installed: 0, onSite: false, hold: expect.stringContaining('Allocate') }]);
  });
  it('expires only affected confirmations after a move and refuses retries with changed payloads or stale state', async () => {
    const f = await fixture();
    const input = await f.plan('Utility');
    const pair = await Promise.all([
      f.manager.post(f.base + '/plan').send(input),
      f.manager.post(f.base + '/plan').send(input),
    ]);
    expect(pair.map((x) => x.body.repeated).sort()).toEqual([false, true]);
    const id = pair[0]!.body.visitId;
    await f.manager
      .post(f.base + '/plan')
      .send({ ...input, goal: 'Changed goal' })
      .expect(409);
    await f.prepare(id);
    await f.check(id, 'work');
    const before = await f.current(id);
    const next = {
      ...input,
      visitId: id,
      expectedVersion: before.version,
      requestId: randomUUID(),
      visitDate: addDays(today, 2),
    };
    await f.manager
      .post(f.base + '/plan')
      .send(next)
      .expect(200);
    const updated = await f.current(id);
    expect(updated).toMatchObject({ dispatched: false, revision: before.revision });
    expect(updated.checks.find((c) => c.id === 'work')?.passed).toBe(true);
    expect(updated.checks.find((c) => c.id === 'crew')?.passed).toBe(false);
    expect(await visitSchedule(db, f.jobId)).toMatchObject([{ visitId: id, visitDate: addDays(today, 2) }]);
    expect(await fieldCrewForDay(db, today)).toEqual([]);
    await f.manager
      .post(f.base + '/plan')
      .send({ ...next, requestId: randomUUID() })
      .expect(409);
    expect(await db.select().from(fieldVisits)).toHaveLength(1);
    expect(await db.select().from(fieldEvidence)).toHaveLength(6);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'field_visit.plan'))).toHaveLength(2);
  });
  it('requires active signed plans, assigned crew acknowledgment, loaded units and the designated PM', async () => {
    const f = await fixture();
    const id = await f.create('Utility');
    expect((await f.board(await loggedIn(f.other.email))).visits).toEqual([]);
    await (await loggedIn(f.assistant.email)).get(f.base).expect(403);
    await f.worker
      .post(f.base + '/plan')
      .send(await f.plan('Theater'))
      .expect(403);
    await f.check(id, 'site', {}, f.worker, 403);
    await f.check(id, 'site');
    await f.check(id, 'crew');
    await f.check(id, 'dispatch', {}, f.office, 403);
    await f.check(id, 'dispatch');
    await f.check(id, 'work', {}, f.worker, 409);
    await f.check(id, 'ack-' + f.tech.id, {}, f.worker);
    f.physical.get(f.network.id)!.rooms[0]!.loaded = 0;
    await f.check(id, 'work', {}, f.worker, 409);
    f.physical.get(f.network.id)!.rooms[0]!.loaded = 1;
    await f.check(id, 'work', {}, f.worker);
    await f.check(id, 'qc', {}, f.manager, 409);
    await f.check(id, 'room-photo', { photos: [await f.media(f.otherJob)] }, f.worker, 400);
    const photoId = await f.media();
    await f.check(id, 'room-photo', { photos: [photoId] }, f.worker);
    await f.check(id, 'qc', {}, f.worker, 403);
    await f.check(id, 'qc');
    expect((await f.current(id)).approved).toBe(true);
    await db.update(photos).set({ deletedAt: new Date() }).where(eq(photos.id, photoId));
    expect((await f.current(id)).approved).toBe(false);
    f.pack.mockResolvedValue(null);
    expect((await f.current(id)).changed).toBe(true);
    expect((await f.current(id)).dispatched).toBe(false);
  });
  it('saves partial inspection proof and distinguishes location-specific tests, PM approval and later signed placement', async () => {
    const f = await fixture();
    const allocation = f.physical.get(f.network.id)!.rooms[0]!;
    allocation.phase = 'prewire';
    const id = await f.create('Utility', { phase: 'prewire', points: ['East wall'], openWalls: true });
    const theater = await f.create('Theater');
    await f.prepare(id);
    await f.check(id, 'work');
    await f.check(id, 'identity');
    await f.check(id, 'length');
    await f.check(id, 'test', { outcome: 'pending' }, f.worker, 400);
    await f.check(
      id,
      'test',
      { outcome: 'pending', ownerId: f.tech.id, dueDate: addDays(today, 2), note: 'Return with a tester.' },
      f.worker,
    );
    expect(await visitQueue(db, f.tech.id, false)).toMatchObject([{ visitId: id, dueDate: addDays(today, 2) }]);
    expect((await fieldProgress(db, f.jobId))?.prewireComplete).toBe(false);
    await f.check(id, 'test');
    const wide = await f.media();
    await f.check(id, 'point-0-wide', { photos: [wide] });
    await f.check(id, 'point-0-detail', { photos: [wide] }, f.manager, 409);
    await f.check(id, 'point-0-detail', { photos: [await f.media()] });
    await f.check(id, 'point-0-label', { photos: [await f.media()] });
    await f.check(id, 'point-0-video', { photos: [await f.media()] }, f.manager, 400);
    await f.check(id, 'point-0-video', { photos: [await f.media(f.jobId, true)] });
    expect(await fieldProgress(db, f.jobId)).toMatchObject({ prewireComplete: true, commissioned: false });
    await f.check(id, 'qc');
    expect(await fieldProgress(db, f.jobId)).toMatchObject({
      prewireComplete: true,
      installationStarted: false,
      commissioned: false,
    });
    const internal = await f.current(id);
    expect(internal).toMatchObject({
      approved: true,
      done: false,
      next: { action: expect.stringContaining('signed client placement'), owner: { id: f.pm.id }, dueDate: today },
    });
    expect(await visitQueue(db, f.pm.id, false)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          visitId: id,
          action: expect.stringContaining('before wall-close'),
          owner: f.pm.name,
        }),
      ]),
    );
    await f.check(id, 'conceal', {}, f.manager, 409);
    await f.check(
      id,
      'walk',
      { outcome: 'pending', ownerId: f.tech.id, dueDate: today, note: 'Return for the client walkthrough.' },
      f.worker,
    );
    expect(await visitQueue(db, f.pm.id, false)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          visitId: id,
          action: expect.stringContaining('before wall-close'),
          owner: f.pm.name,
        }),
      ]),
    );
    expect(await visitQueue(db, f.tech.id, false)).toMatchObject([{ visitId: id, owner: f.tech.name }]);
    await f.check(id, 'walk', { photos: [await f.media()] });
    await f.check(id, 'conceal', {}, f.manager, 409);
    await f.check(id, 'placement', { photos: [await f.media()] }, f.manager, 400);
    expect((await f.current(id)).checks.find((c) => c.id === 'conceal')?.passed).toBe(false);
    expect((await db.execute(sql`select id from autosms.messages`)).rows).toEqual([]);
    await f.check(id, 'placement', { photos: [await f.media()], signer: 'Property owner' });
    await f.check(id, 'conceal');
    expect((await f.current(id)).done).toBe(true);
    await f.check(
      id,
      'location',
      { outcome: 'pending', ownerId: f.pm.id, dueDate: today, note: 'Move the drop to the south wall.' },
      f.worker,
    );
    expect(await f.current(id)).toMatchObject({ changed: true, done: false, approved: false, dispatched: false });
    expect((await f.current(theater)).changed).toBe(false);
    expect(await visitQueue(db, f.pm.id, false)).toEqual(
      expect.arrayContaining([expect.objectContaining({ visitId: id, action: expect.stringContaining('south wall') })]),
    );
    const changed = await f.current(id);
    f.signed.rooms[0]!.fingerprint = 'new location';
    await f.manager
      .post(f.base + '/plan')
      .send(
        await f.plan('Utility', {
          visitId: id,
          expectedVersion: changed.version,
          phase: 'prewire',
          points: ['South wall'],
          openWalls: true,
        }),
      )
      .expect(200);
    const reissued = await f.current(id);
    expect(reissued.checks.every((c) => !c.passed)).toBe(true);
    expect(reissued.history.some((e) => e.label.includes('East wall') && e.photos.includes(wide))).toBe(true);
    expect(await db.execute(sql`select id from purchasing.orders`).then((r) => r.rows)).toEqual([]);
  });
  it('requires real on-site feature checks and retains the failed test when a retest reopens quality', async () => {
    const f = await fixture();
    f.signed.rooms[0]!.itemIds = [f.network.id];
    f.signed.rooms.pop();
    const id = await f.create('Utility', { commission: true, network: true });
    await f.prepare(id);
    await f.check(id, 'work', {}, f.manager, 409);
    await f.check(id, 'network');
    await f.check(id, 'work');
    await f.check(id, 'room-photo', { photos: [await f.media()] });
    await f.check(id, 'feature-0', {}, f.manager, 409);
    f.physical.get(f.network.id)!.rooms[0]!.installed = 1;
    f.physical.get(f.network.id)!.installed = 1;
    await f.check(id, 'feature-0');
    await f.check(id, 'feature-1');
    expect(await fieldProgress(db, f.jobId)).toMatchObject({ commissioned: false, handoverBlockers: [] });
    await f.check(id, 'qc');
    expect(await fieldProgress(db, f.jobId)).toMatchObject({ commissioned: true, handoverBlockers: [] });
    const before = await f.current(id);
    expect(before.done).toBe(true);
    await f.check(id, 'feature-0', { outcome: 'failed', ownerId: f.pm.id, dueDate: today, note: 'Source drops out.' });
    expect((await f.current(id)).done).toBe(false);
    await f.check(id, 'feature-0');
    const after = await f.current(id);
    expect(after.history.filter((e) => e.checkId === 'feature-0').map((e) => e.outcome)).toEqual([
      'passed',
      'failed',
      'passed',
    ]);
    expect(after.checks.find((c) => c.id === 'feature-1')?.passed).toBe(true);
    expect(after.approved).toBe(false);
    await f.check(id, 'qc');
    expect((await f.current(id)).done).toBe(true);
    f.physical.get(f.network.id)!.rooms[0]!.installVersion = 'new equipment';
    const replacement = await f.current(id);
    expect(replacement.done).toBe(false);
    expect(replacement.approved).toBe(false);
    expect(replacement.checks.find((c) => c.id === 'feature-1')?.passed).toBe(false);
    expect(replacement.checks.find((c) => c.id === 'work')?.passed).toBe(true);
    expect((await fieldProgress(db, f.jobId))?.handoverBlockers).toHaveLength(1);
    await f.check(id, 'qc', {}, f.manager, 409);
    await f.check(id, 'feature-0');
    await f.check(id, 'feature-1');
    await f.check(id, 'qc');
    expect((await f.current(id)).done).toBe(true);
    f.signed.rooms[0]!.fingerprint = 'changed drawing';
    expect((await f.current(id)).done).toBe(false);
  });
  it('retains independent checks after a date change, updates the related follow-up and never uses a different room’s stock', async () => {
    const f = await fixture();
    const a = f.physical.get(f.network.id)!.rooms[0]!;
    const id = await f.create('Utility');
    const later = addDays(today, 6);
    await f.check(id, 'site', {
      outcome: 'pending',
      ownerId: f.pm.id,
      dueDate: today,
      note: 'Confirm the new access window.',
    });
    const before = await f.current(id);
    await f.manager
      .post(f.base + '/plan')
      .send(await f.plan('Utility', { visitId: id, expectedVersion: before.version, visitDate: later }))
      .expect(200);
    expect(await visitQueue(db, f.pm.id, false)).toMatchObject([{ dueDate: later, visitId: id }]);
    await f.check(id, 'site');
    await f.check(id, 'crew');
    a.room = 'Theater';
    a.courier = { receiver: 'Other room', fallback: 'Elsewhere', eta: later };
    f.physical.get(f.network.id)!.courier = a.courier;
    expect((await f.current(id)).materials).toMatchObject([{ received: 0, usable: 0, staged: 0, courier: null }]);
    await f.check(id, 'dispatch', {}, f.manager, 409);
    a.room = 'Utility';
    a.phase = 'trim';
    await f.check(id, 'dispatch', {}, f.manager, 409);
    a.phase = 'install';
    a.visitId = randomUUID();
    await f.check(id, 'dispatch', {}, f.manager, 409);
    a.visitId = id;
    expect((await f.current(id)).materials).toMatchObject([{ received: 1, courier: null, eta: null }]);
    await f.check(id, 'dispatch');
    await f.check(id, 'work', {}, f.manager, 409);
    expect(await fieldProgress(db, f.jobId)).toMatchObject({ installationStarted: false });
  });
  it('keeps a separate walkthrough behind prewire inspection and a trade confirmation', async () => {
    const f = await fixture();
    f.physical.get(f.network.id)!.rooms[0]!.phase = 'prewire';
    const rough = await f.create('Utility', { phase: 'prewire', points: ['Door contact'], openWalls: true });
    const walk = await f.create('Utility', {
      phase: 'pre_drywall',
      priorVisitId: rough,
      materials: [],
      noMaterialsReason: 'Review the placement only.',
      trade: 'Confirm access with the builder.',
    });
    const work = await f.current(rough);
    expect(work.checks.some((c) => c.id === 'placement')).toBe(false);
    await f.check(walk, 'site');
    await f.check(walk, 'crew');
    await f.check(walk, 'dispatch', {}, f.manager, 409);
    await f.check(walk, 'trade');
    expect((await f.current(walk)).blockers).toContain('Finish the prewire inspection for this room.');
    await f.check(walk, 'dispatch', {}, f.manager, 409);
    await f.manager
      .post(f.base + '/plan')
      .send(await f.plan('Theater', { phase: 'pre_drywall', priorVisitId: rough }))
      .expect(400);
    await f.manager
      .post(f.base + '/plan')
      .send(
        await f.plan('Utility', {
          phase: 'prewire',
          points: ['Door contact'],
          openWalls: true,
          visitId: rough,
          expectedVersion: work.version,
          visitDate: addDays(today, 1),
        }),
      )
      .expect(409);
    const initial = await f.create('Theater', {
      phase: 'initial',
      materials: [],
      noMaterialsReason: 'Measure and check access.',
    });
    await f.prepare(initial);
    await f.check(initial, 'walk', { photos: [await f.media()] }, f.office, 403);
    await f.check(initial, 'walk', { photos: [await f.media()] });
    await f.check(initial, 'qc');
    expect((await f.current(initial)).done).toBe(true);
    expect((await f.current(initial)).checks.some((c) => c.id === 'placement')).toBe(false);
  });
  it('requires distinct trim damage, identification and performance records and keeps a failed retest open', async () => {
    const f = await fixture();
    f.physical.get(f.network.id)!.rooms[0]!.phase = 'trim';
    const id = await f.create('Utility', { phase: 'trim' });
    await f.prepare(id);
    await f.check(id, 'work', {}, f.manager, 409);
    await f.check(id, 'damage');
    await f.check(id, 'work');
    await f.check(id, 'identity');
    await f.check(id, 'qc', {}, f.manager, 409);
    await f.check(id, 'test');
    await f.check(id, 'qc');
    expect((await f.current(id)).done).toBe(true);
    await f.check(id, 'test', {
      outcome: 'failed',
      ownerId: f.tech.id,
      dueDate: today,
      note: 'Retest the damaged connector.',
    });
    expect((await f.current(id)).approved).toBe(false);
    expect(await visitQueue(db, f.tech.id, false)).toHaveLength(1);
    await f.check(id, 'test');
    await f.check(id, 'qc');
    expect(await visitQueue(db, f.tech.id, false)).toHaveLength(0);
  });
  it('keeps unreviewed jobs tentative and allows a manager to cancel without manufacturing work', async () => {
    const f = await fixture();
    f.signed.rooms[0]!.accepted = false;
    const id = await f.create('Utility');
    await f.check(id, 'site');
    await f.check(id, 'crew');
    await f.check(id, 'dispatch', {}, f.manager, 409);
    const visit = await f.current(id);
    await f.manager
      .post(f.base + '/cancel')
      .send({ requestId: randomUUID(), expectedVersion: visit.version, visitId: id, reason: 'Access unavailable.' })
      .expect(200);
    expect(await visitSchedule(db, f.jobId)).toMatchObject([{ cancelled: true }]);
    expect(await fieldProgress(db, f.jobId)).toMatchObject({ installationStarted: false, commissioned: false });
    expect(await fieldCrewForDay(db, today)).toEqual([]);
  });
  it('shares discovery, permissions, strict inputs, replay and audit with the agent API and MCP', async () => {
    const f = await fixture();
    const read = await f.token(f.tech.id, ['crm:read', 'projects:read']);
    const write = await f.token(f.tech.id, ['crm:read', 'projects:write']);
    const lead = await f.token(f.pm.id, ['crm:read', 'projects:write']);
    const call = (token: string, name: string, body: object) =>
      request(app)
        .post('/api/agent/tools/' + name)
        .set('Authorization', 'Bearer ' + token)
        .send(body);
    const discovery = await request(app)
      .get('/api/agent/tools')
      .set('Authorization', 'Bearer ' + write)
      .expect(200);
    const names = (discovery.body as { name: string }[]).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['job_field_visits', 'job_record_visit_issue']));
    expect(names).not.toContain('job_plan_visit');
    const args = { jobId: f.jobId, ...(await f.plan('Utility')) };
    await call(write, 'job_plan_visit', args).expect(403);
    const result = await call(lead, 'job_plan_visit', args).expect(200);
    const id = result.body.result.visitId;
    const v: VisitView = (await call(read, 'job_field_visits', { jobId: f.jobId }).expect(200)).body.result.visits[0];
    expect(v.id).toBe(id);
    const issue = {
      jobId: f.jobId,
      visitId: id,
      requestId: randomUUID(),
      checkId: 'work',
      expectedVersion: v.version,
      outcome: 'pending',
      note: 'Return to finish.',
      ownerId: f.tech.id,
      dueDate: today,
    };
    await call(read, 'job_record_visit_issue', issue).expect(403);
    await call(write, 'job_record_visit_issue', { ...issue, outcome: 'passed' }).expect(400);
    await call(write, 'job_record_visit_issue', { ...issue, note: 'Password: private' }).expect(400);
    await call(write, 'job_record_visit_issue', { ...issue, actorId: f.admin.id }).expect(400);
    await call(write, 'job_record_visit_issue', { ...issue, photos: [await f.media()] }).expect(403);
    await call(write, 'job_record_visit_issue', issue).expect(200);
    expect((await call(write, 'job_record_visit_issue', issue).expect(200)).body.result.repeated).toBe(true);
    await request(app)
      .post(f.base + '/check')
      .set('Authorization', 'Bearer ' + write)
      .send({
        requestId: randomUUID(),
        visitId: id,
        expectedVersion: (await f.current(id)).version,
        checkId: 'work',
        note: 'Recorded on site.',
        outcome: 'passed',
      })
      .expect(403);
    const mcp = await request(app)
      .post('/mcp')
      .set('Authorization', 'Bearer ' + read)
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'job_field_visits', arguments: { jobId: f.jobId, history: true } },
      });
    expect(mcp.body.result.content[0].text).toContain('Return to finish.');
    expect(mcp.body.result.content[0].text).not.toContain('/layout/plan');
    expect((await f.current(id, f.worker)).drawings).toEqual([{ name: 'Layout', href: '/layout/plan' }]);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'field_visit.check'))).toHaveLength(1);
  });
});
