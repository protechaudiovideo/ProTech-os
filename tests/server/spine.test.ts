// The job spine (docs/features/platform-spine.md, SPN-xxx): job links and auto-linking, the job summary and
// hub tabs, the shared catalog's rack fields, the equipment status rules (a bot cannot mark Staged or
// Installed), and the business rules store.
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import { auditLog, businessRules, customers, matchReviews, products, projects as coreProjects, properties } from '@shared/schema';
import * as P from '@shared/schema/projects';
import * as Track from '@shared/schema/protrack';
import { purchaseOrders, purchaseShipments } from '@shared/schema/purchasing';
import * as T from '@shared/schema/timeclock';
import { kgearProjects } from '@shared/schema/kgear';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { equipmentStatusLabel, normalizeEquipmentStatus, marksStagedOrInstalled } from '@shared/projects/equipment-status';
import { autoLinkJobs, jobCandidates } from '../../server/spine/links';
import { getJobSummary } from '../../server/spine/summary';
import { prefillRackFieldsFromRackBuilder } from '../../server/spine/catalog';
import { getBusinessRules } from '../../server/rules/store';
import { resetProjectsApp } from '../../server/projects';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

async function people() {
  const admin = await createUser({ email: 'ben@example.com', role: 'admin', name: 'Ben Admin' });
  await createUser({ email: 'mike@example.com', role: 'project_manager', name: 'Mike Manager' });
  const tech = await createUser({ email: 'jules@example.com', role: 'technician', name: 'Jules Tech' });
  return { admin, tech, ben: await loggedIn('ben@example.com'), mike: await loggedIn('mike@example.com'), jules: await loggedIn('jules@example.com') };
}

async function token(ben: Awaited<ReturnType<typeof loggedIn>>, userId: string, scopes: string[]) {
  const res = await ben.post('/api/admin/tokens').send({ name: 'GrokBot', userId, scopes });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.token as string;
}

const bearer = (t: string) => ({
  get: (url: string) => request(app).get(url).set('Authorization', `Bearer ${t}`),
  patch: (url: string) => request(app).patch(url).set('Authorization', `Bearer ${t}`),
  post: (url: string) => request(app).post(url).set('Authorization', `Bearer ${t}`),
  put: (url: string) => request(app).put(url).set('Authorization', `Bearer ${t}`),
});

async function mcpCall(t: string, name: string, args: Record<string, unknown> = {}) {
  const res = await request(app).post('/mcp').set('Authorization', `Bearer ${t}`).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  const text = String(res.body.result?.content?.[0]?.text ?? res.body.error?.message ?? '');
  return { isError: res.body.result?.isError === true || !!res.body.error, text, json: (() => { try { return JSON.parse(text); } catch { return undefined; } })() };
}

/** A customer with an address and one D-Tools job. */
async function job(opts: { customer?: string; name?: string; number?: string; dtoolsId?: string } = {}) {
  const [c] = await db.insert(customers).values({ displayName: opts.customer ?? 'Emil Smith', email: 'emil@example.com', firstName: 'Emil' }).returning();
  const [site] = await db.insert(properties).values({ customerId: c!.id, address1: '12 Elm St', city: 'Philadelphia', state: 'PA', postalCode: '19103' }).returning();
  const [p] = await db.insert(coreProjects).values({
    customerId: c!.id, propertyId: site!.id, name: opts.name ?? 'Kitchen and theater', number: opts.number ?? 'P-68', dtoolsId: opts.dtoolsId ?? 'dt-68',
    dtoolsStageGroup: 'In Progress', dtoolsStage: 'Ordering',
  }).returning();
  return { customer: c!, job: p! };
}

beforeEach(async () => {
  await resetDb();
  resetProjectsApp();
});

describe('SPN-001..006 job links and auto-linking', () => {
  it('links each module record by D-Tools id, number, or exact customer + name, and lists the rest for review', async () => {
    const { ben, admin } = await people();
    const { job: j } = await job();
    const { job: other } = await job({ customer: 'Olivia Park', name: 'Whole home', number: 'P-70', dtoolsId: 'dt-70' });
    const [byId] = await db.insert(P.projects).values({ name: 'Anything', dtoolsProjectId: 'dt-68' }).returning();
    const [byNumber] = await db.insert(P.projects).values({ name: 'Olivia list', dtoolsProjectNumber: 'P-70' }).returning();
    const [byName] = await db.insert(T.projects).values({ name: 'Kitchen and theater', clientName: 'Emil Smith' }).returning();
    const [unmatched] = await db.insert(T.projects).values({ name: 'Shop time' }).returning();
    const [design] = await db.insert(kgearProjects).values({ userId: admin.id, name: 'Olivia Park - Whole home', data: {} }).returning();

    const counts = await autoLinkJobs(db);
    expect(counts.projects).toMatchObject({ linked: 2, toReview: 0 });
    expect(counts.timeclock).toMatchObject({ linked: 1, toReview: 1 });
    expect(counts.kgear).toMatchObject({ linked: 1 });
    const linkOf = async (t: typeof P.projects | typeof T.projects, id: string) => (await db.select().from(t).where(eq(t.id, id)))[0]!.coreProjectId;
    expect(await linkOf(P.projects, byId!.id)).toBe(j.id);
    expect(await linkOf(P.projects, byNumber!.id)).toBe(other.id);
    expect(await linkOf(T.projects, byName!.id)).toBe(j.id);
    expect(await linkOf(T.projects, unmatched!.id)).toBeNull();
    expect((await db.select().from(kgearProjects).where(eq(kgearProjects.id, design!.id)))[0]!.coreProjectId).toBe(other.id);

    // Idempotent: a second run changes nothing and adds no review items.
    const again = await autoLinkJobs(db);
    expect(again.projects).toMatchObject({ linked: 0, alreadyLinked: 2 });
    expect(again.timeclock).toMatchObject({ linked: 0, toReview: 1 });
    expect(await db.select().from(matchReviews)).toHaveLength(1);

    // The Link review list shows the leftover; the CRM's own review list does not.
    const review = await ben.get('/api/jobs/link-review/items');
    expect(review.status).toBe(200);
    expect(review.body.items).toHaveLength(1);
    expect(review.body.items[0]).toMatchObject({ module: 'timeclock', sourceRef: unmatched!.id, reason: 'no_match' });
    expect((await ben.get('/api/crm/reviews')).body.items).toHaveLength(0);

    // An admin resolves it to a job; then it is linked and the item is resolved.
    const resolved = await ben.post(`/api/jobs/link-review/${review.body.items[0].id}/resolve`).send({ coreProjectId: j.id });
    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
    expect(await linkOf(T.projects, unmatched!.id)).toBe(j.id);
    expect((await ben.get('/api/jobs/link-review/items')).body.items).toHaveLength(0);
    const [entry] = await db.select().from(auditLog).where(eq(auditLog.action, 'job_links.set'));
    expect(entry).toMatchObject({ entityId: unmatched!.id, after: j.id });
  });

  it('several matches go to review with the candidates; an admin unlinking a record is never undone', async () => {
    const { ben } = await people();
    const { job: a } = await job({ name: 'Theater', number: 'P-1', dtoolsId: 'dt-1' });
    const [c] = await db.select().from(customers).where(eq(customers.id, a.customerId!));
    await db.insert(coreProjects).values({ customerId: c!.id, name: 'Theater', number: 'P-2', dtoolsId: 'dt-2' });
    const [tp] = await db.insert(T.projects).values({ name: 'Theater', clientName: 'Emil Smith' }).returning();
    expect((await autoLinkJobs(db)).timeclock).toMatchObject({ linked: 0, toReview: 1 });
    const [r] = await db.select().from(matchReviews);
    expect(r).toMatchObject({ reason: 'several_matches' });
    expect((r!.details as { candidateIds: string[] }).candidateIds).toHaveLength(2);

    // Picking the job from the module page, then clearing it: auto-link leaves it alone afterwards.
    expect((await ben.put(`/api/jobs/links/timeclock/${tp!.id}`).send({ coreProjectId: a.id })).body.job).toMatchObject({ id: a.id, customerName: 'Emil Smith' });
    expect((await ben.put(`/api/jobs/links/timeclock/${tp!.id}`).send({ coreProjectId: null })).body.coreProjectId).toBeNull();
    expect((await autoLinkJobs(db)).timeclock).toMatchObject({ linked: 0, leftAlone: 1 });
  });

  it('only admins and Customers managers (in a session) may change a link; module viewers may read it', async () => {
    const { ben, mike, jules, tech } = await people();
    const { job: j } = await job();
    const [pp] = await db.insert(P.projects).values({ name: 'Materials' }).returning();
    expect((await jules.get(`/api/jobs/links/projects/${pp!.id}`)).body).toMatchObject({ coreProjectId: null, canEdit: false });
    expect((await jules.put(`/api/jobs/links/projects/${pp!.id}`).send({ coreProjectId: j.id })).status).toBe(403);
    expect((await mike.put(`/api/jobs/links/projects/${pp!.id}`).send({ coreProjectId: j.id })).status).toBe(403);
    expect((await ben.put(`/api/jobs/links/projects/${pp!.id}`).send({ coreProjectId: '00000000-0000-4000-8000-000000000000' })).status).toBe(400);
    expect((await ben.put(`/api/jobs/links/projects/${pp!.id}`).send({ coreProjectId: j.id })).status).toBe(200);
    // Module access still applies: a technician has no Proposals access.
    expect((await jules.get('/api/jobs/links/proposals/x')).status).toBe(403);
    expect((await ben.get('/api/jobs/links/nope/x')).status).toBe(404);
    // A bot token cannot change links.
    const t = await token(ben, tech.id, ['crm:read', 'crm:write', 'projects:read']);
    expect((await bearer(t).put(`/api/jobs/links/projects/${pp!.id}`).send({ coreProjectId: null })).status).toBe(403);
  });

  it('jobCandidates: proposals match on the linked CRM customer; a D-Tools number in a free-text name counts', () => {
    const jobs = [
      { id: 'a', name: 'Theater', number: 'P-68', dtoolsId: 'x', customerId: 'c1', customerName: 'Emil Smith' },
      { id: 'b', name: 'Theater', number: 'P-70', dtoolsId: 'y', customerId: 'c2', customerName: 'Olivia Park' },
    ];
    const rec = { id: 'r', name: 'theater', client: 'Fieldline name', number: null, dtoolsId: null, customerId: 'c2', coreProjectId: null };
    expect(jobCandidates(rec, jobs)).toEqual({ rule: 'customer_name', ids: ['b'] });
    expect(jobCandidates({ ...rec, customerId: null, client: null, name: 'P-68 rough-in' }, jobs)).toEqual({ rule: 'dtools_number', ids: ['a'] });
    expect(jobCandidates({ ...rec, customerId: null, client: null, name: 'P-688' }, jobs).ids).toEqual([]);
  });
});

describe('SPN-010..015 job summary and hub tabs', () => {
  it('keeps package sources distinct from label candidates and resolves the return path without attaching anything', async () => {
    const { ben, admin } = await people();
    const { job: j } = await job();
    const [list] = await db.insert(P.projects).values({ name: 'Audio', coreProjectId: j.id }).returning();
    const [item] = await db.insert(P.items).values({ projectId: list!.id, itemName:'Amp' }).returning();
    const [u] = await db.insert(Track.users).values({ email:'receiver@example.test' }).returning();
    const parcels = await db.insert(Track.packages).values(['P-68','P-68','Sam P-68 Audio','P-680','P-68'].map((poNumber,i) =>
      ({ userId:u!.id, trackingNumber:'box-'+i, isReturn:i===4, carrier:'ups' as const, poNumber }))).returning();
    await db.insert(P.packageItemLinks).values({ packageId:parcels[0]!.id, projectItemId:item!.id, setBy:'test' });
    const [order] = await db.insert(purchaseOrders).values({
      vendor:'Test', poName:'Audio', shipToLabel:'Warehouse', coreProjectId:j.id, projectId:list!.id,
    }).returning();
    await db.insert(purchaseShipments).values([0,1,4].map(i => ({ packageId:parcels[i]!.id, trackingNumber:'box-'+i, orderId:order!.id })));
    const res = await ben.get(`/api/jobs/${j.id}/packages`).expect(200);
    expect(res.body.packages).toHaveLength(2);
    expect(res.body.packages).toContainEqual(expect.objectContaining({ id:parcels[0]!.id, items:['Amp'] }));
    expect(res.body.candidates.map((p:{id:string})=>p.id)).toEqual([parcels[2]!.id]);
    expect((await getJobSummary(db,j.id))!.counts.packages).toBe(2);
    const reverse = await ben.get(`/api/jobs/package/${parcels[1]!.id}/jobs`).expect(200);
    expect(reverse.body.jobs).toEqual([{ id:j.id, name:j.name }]);
    expect((await db.select().from(P.packageItemLinks))).toHaveLength(1);
    const scoped = await token(ben,admin.id,['crm:read']);
    expect((await mcpCall(scoped,'crm_job_packages',{jobId:j.id})).isError).toBe(true);
    const allowed = await token(ben,admin.id,['crm:read','protrack:read']);
    expect((await mcpCall(allowed,'crm_job_packages',{jobId:j.id})).json).toEqual(res.body);
    expect((await mcpCall(allowed,'crm_package_jobs',{packageId:parcels[1]!.id})).json).toEqual(reverse.body);
  });

  it('returns customer, address, stage and per-module counts; tabs follow module access; no costs', async () => {
    const { ben, jules, tech } = await people();
    const { job: j, customer } = await job();
    const [pp] = await db.insert(P.projects).values({ name: 'Materials', coreProjectId: j.id }).returning();
    await db.insert(P.items).values([
      { projectId: pp!.id, itemName: 'Sanus mount', qtyRequired: 2, costPerUnit: '99.00', lastUpdatedStatus1: 'Staples' },
      { projectId: pp!.id, itemName: 'Old line', qtyRequired: 1, lastUpdatedStatus1: 'Returned' },
    ]);
    const [tcUser] = await db.insert(T.users).values({ username: 'jules', firstName: 'Jules', lastName: 'Tech', coreUserId: tech.id }).returning();
    const [tp] = await db.insert(T.projects).values({ name: 'Kitchen', coreProjectId: j.id }).returning();
    await db.insert(T.timeEntries).values([
      { userId: tcUser!.id, projectId: tp!.id, clockInTime: new Date('2026-12-01T13:00:00Z'), clockOutTime: new Date('2026-12-01T17:30:00Z'), breakMinutes: 30, locationType: 'on-site' },
      { userId: 'someone-else', projectId: tp!.id, clockInTime: new Date('2026-12-02T13:00:00Z'), clockOutTime: new Date('2026-12-02T15:00:00Z'), locationType: 'on-site' },
    ]);

    const s = await getJobSummary(db, j.id);
    expect(s).toMatchObject({
      name: 'Kitchen and theater', number: 'P-68', stage: { label: 'In Progress · Ordering' },
      customer: { id: customer.id, name: 'Emil Smith' }, address: '12 Elm St, Philadelphia, PA 19103',
      counts: { equipmentLines: 1, timeEntries: 2, packages: 0, signDocuments: 0, intakes: 0, proposals: 0, designs: 0, racks: 0 },
    });
    expect(s!.links.projects).toEqual([{ id: pp!.id, name: 'Materials' }]);

    const res = await ben.get(`/api/jobs/${j.id}/summary`);
    expect(res.status).toBe(200);
    expect(res.body.counts.equipmentLines).toBe(1);
    expect((await ben.get('/api/jobs/00000000-0000-4000-8000-000000000000/summary')).status).toBe(404);

    const eq1 = await jules.get(`/api/jobs/${j.id}/equipment`);
    expect(eq1.status).toBe(200);
    expect(eq1.body.items.find((i: { itemName: string }) => i.itemName === 'Sanus mount')).toMatchObject({ statusLabel: 'NextFab', qtyRequired: 2 });
    expect(JSON.stringify(eq1.body)).not.toMatch(/cost|99\.00/i);

    // Technicians see only their own time; admins see everyone's.
    const mine = await jules.get(`/api/jobs/${j.id}/time`);
    expect(mine.body).toMatchObject({ everyone: false, totalHours: 4 });
    expect(mine.body.entries).toHaveLength(1);
    expect((await ben.get(`/api/jobs/${j.id}/time`)).body).toMatchObject({ everyone: true, totalHours: 6 });

    // Technicians have no Sign access: documents tab returns null for Sign.
    expect((await jules.get(`/api/jobs/${j.id}/documents`)).body).toMatchObject({ sign: null });
    expect((await ben.get(`/api/jobs/${j.id}/documents`)).body).toEqual({ sign: [], intakes: [] });
    expect((await ben.get(`/api/jobs/${j.id}/packages`)).body).toEqual({ packages: [], candidates: [] });
  });

  it('the crm_get_job_summary tool works for a crm:read token, and the cron runner path is untouched', async () => {
    const { ben, tech } = await people();
    const { job: j } = await job();
    const t = await token(ben, tech.id, ['crm:read']);
    const r = await mcpCall(t, 'crm_get_job_summary', { jobId: j.id });
    expect(r.isError, r.text).toBe(false);
    expect(r.json).toMatchObject({ id: j.id, customer: { name: 'Emil Smith' } });
    expect((await request(app).get('/api/jobs/spine-auto-link')).status).toBe(403);
  });
});

describe('SPN-020..023 one product catalog with rack fields', () => {
  it('prefills from Rack Builder devices by manufacturer + model, never over manual values; manage-only edits; no cost', async () => {
    const { ben, jules, mike } = await people();
    const [triad] = await db.insert(products).values({ name: 'Triad amp', brand: 'Triad', model: 'TS-PAMP8-100', unitCostCents: 50_000, msrpCents: 90_000 }).returning();
    const [other] = await db.insert(products).values({ name: 'Other', brand: 'Acme', model: 'X1' }).returning();
    await db.execute(sql`insert into rackbuilder.devices (manufacturer, model, category, ru, depth_in, weight_lb, watts, rack_mountable, width)
      values ('triad', 'ts-pamp8-100 ', 'Amplifier', 1, 14.5, 12, 300, true, 'full'), ('Acme', 'X1', 'Other', 2, 10, 5, 20, true, 'half')`);
    await db.update(products).set({ rackUnits: 3, rackFieldsSource: 'manual' }).where(eq(products.id, other!.id));
    expect(await prefillRackFieldsFromRackBuilder(db)).toEqual({ filled: 1 });
    expect(await prefillRackFieldsFromRackBuilder(db)).toEqual({ filled: 0 });

    const search = await jules.get('/api/catalog/products?q=triad');
    expect(search.status).toBe(200);
    expect(search.body.items[0].rack).toMatchObject({ rackUnits: 1, depthIn: 14.5, rackWidth: 'full', watts: 300, rackMountable: true, source: 'rackbuilder' });
    expect(JSON.stringify(search.body)).not.toMatch(/unitCost|50000/);
    expect(search.body.canEditRack).toBe(false);
    expect((await ben.get('/api/catalog/products?rack=1')).body.total).toBe(2);
    expect((await ben.get(`/api/catalog/products/${other!.id}`)).body.rack.rackUnits).toBe(3);

    expect((await jules.patch(`/api/catalog/products/${triad!.id}/rack`).send({ rackUnits: 2 })).status).toBe(403);
    expect((await mike.patch(`/api/catalog/products/${triad!.id}/rack`).send({ rackUnits: 2 })).status).toBe(403);
    expect((await ben.patch(`/api/catalog/products/${triad!.id}/rack`).send({ rackUnits: -1 })).status).toBe(400);
    const edited = await ben.patch(`/api/catalog/products/${triad!.id}/rack`).send({ rackUnits: 1, poeBudgetW: 0, networkPorts: 2, outletCount: null });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.rack).toMatchObject({ rackUnits: 1, networkPorts: 2, source: 'manual' });
    const [entry] = await db.select().from(auditLog).where(eq(auditLog.action, 'product.rack_fields'));
    expect(entry?.entityId).toBe(triad!.id);
  });
});

describe('SPN-040..042 equipment line status and human-only Staged / Installed', () => {
  it('maps Staples ↔ NextFab and spots staged/installed changes', () => {
    expect(equipmentStatusLabel('Staples')).toBe('NextFab');
    expect(equipmentStatusLabel('Van')).toBe('Van');
    expect(normalizeEquipmentStatus('NextFab')).toBe('Staples');
    expect(marksStagedOrInstalled({ installed: 'Yes' }, { installed: 'No' })).toBe(true);
    expect(marksStagedOrInstalled({ installed: 'Yes' }, { installed: 'Yes' })).toBe(false);
    expect(marksStagedOrInstalled({ inBinReady: 'No', lastUpdatedStatus1: 'Van' }, {})).toBe(false);
    expect(marksStagedOrInstalled({ qtyStaged: 1 }, { qtyStaged: null })).toBe(true);
  });

  it('a bot token cannot mark a line Staged or Installed (REST and MCP); a person can; NextFab is stored as Staples', async () => {
    const { ben, mike, admin } = await people();
    const [pp] = await db.insert(P.projects).values({ name: 'Materials' }).returning();
    const [item] = await db.insert(P.items).values({ projectId: pp!.id, itemName: 'TV', qtyRequired: 2 }).returning();
    const t = await token(ben, admin.id, ['projects:read', 'projects:write']);
    const bot = bearer(t);

    const blocked = await bot.patch(`/api/projects/items/${item!.id}`).send({ installed: 'Yes' });
    expect(blocked.status).toBe(403);
    expect(blocked.body.code ?? blocked.body.message).toBeTruthy();
    expect((await bot.patch(`/api/projects/items/${item!.id}`).send({ inBinReady: 'Yes' })).status).toBe(403);
    expect((await bot.patch(`/api/projects/items/${item!.id}`).send({ qtyInstalled: 1 })).status).toBe(403);
    expect((await bot.post(`/api/projects/projects/${pp!.id}/items`).send({ itemName: 'Pre-installed', installed: 'Yes' })).status).toBe(403);
    const viaTool = await mcpCall(t, 'projects_update_item', { id: item!.id, body: { installed: 'Yes' } });
    expect(viaTool.isError).toBe(true);
    expect(viaTool.text).toMatch(/Only a person/);

    // Status and quantities are fine for a bot, and "NextFab" is stored as "Staples".
    const moved = await bot.patch(`/api/projects/items/${item!.id}`).send({ lastUpdatedStatus1: 'NextFab', qtyOrdered: 2 });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body).toMatchObject({ lastUpdatedStatus1: 'Staples', installed: 'No' });

    // A person may.
    const done = await mike.patch(`/api/projects/items/${item!.id}`).send({ installed: 'Yes', qtyStaged: 2, qtyInstalled: 1 });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ installed: 'Yes', qtyStaged: 2, qtyInstalled: 1 });
  });

  it('admins can add the missing SOP statuses to the dropdown without changing existing ones', async () => {
    const { ben, jules } = await people();
    await ben.get('/api/projects/dropdown-options'); // first start seeds the defaults
    const before = (await ben.get('/api/projects/dropdown-options')).body.filter((o: { type: string }) => o.type === 'status');
    expect((await jules.post('/api/projects/dropdown-options/sop-statuses').send({})).status).toBe(403);
    const res = await ben.post('/api/projects/dropdown-options/sop-statuses').send({});
    expect(res.status).toBe(200);
    expect(res.body.added).toEqual(['Client Supplied', 'Ordered', 'Couriered', 'NextFab', 'Inventory']);
    const after = (await ben.get('/api/projects/dropdown-options')).body.filter((o: { type: string }) => o.type === 'status');
    for (const o of before) expect(after.find((a: { id: string }) => a.id === o.id)).toMatchObject({ value: o.value, sortOrder: o.sortOrder });
    expect((await ben.post('/api/projects/dropdown-options/sop-statuses').send({})).body.added).toEqual([]);
  });
});

describe('SPN-030..034 business rules', () => {
  it('reads previously saved labor settings without losing the project and service rates', async () => {
    const saved = { ...DEFAULT_BUSINESS_RULES.laborRates, standardCents: 26000, withAlmanCents: 31000,
      changeOrderPerTechCents: 11500, changeOrderCrewCents: 15000, notes: 'Custom label' };
    await db.insert(businessRules).values({ key: 'laborRates', value: saved });
    const { changeOrderCrewCents: _retired, ...editable } = saved;
    expect((await getBusinessRules(db)).laborRates).toEqual({ ...editable, changeOrderTechnicianCents: 12500, changeOrderTechnicianCap: 2 });
  });

  it('defaults come from the decisions; admins edit with an audit entry; others cannot; field roles see scope sections only', async () => {
    const { ben, mike, jules, tech, admin } = await people();
    const rules = await getBusinessRules(db);
    expect(rules.laborRates).toMatchObject({ standardCents: 25_000, withAlmanCents: 29_500, changeOrderTechnicianCents: 12_500, changeOrderTechnicianCap: 2, changeOrderPerTechCents: 12_500 });
    expect(rules.paymentTerms.standard.milestones.map((m) => m.percent)).toEqual([50, 40, 10]);
    expect(rules.paymentTerms.wholeHome.milestones.map((m) => m.percent)).toEqual([30, 30, 30, 10]);
    expect(rules.shipTo.primary).toMatchObject({ name: 'NextFab', line1: '1800 N American St', city: 'Philadelphia' });
    expect(rules.orderTiming).toMatchObject({ standardDaysBefore: 14, courierDaysBefore: 4, recheckDaysBefore: 2 });
    expect(rules.cardSplit.thresholdCents).toBe(500_000);

    const full = await ben.get('/api/business-rules');
    expect(full.body).toMatchObject({ canEdit: true, limited: false });
    expect(full.body.meta.defaults).toContain('laborRates');

    const field = await jules.get('/api/business-rules');
    expect(field.body.limited).toBe(true);
    expect(field.body.rules.laborRates).toBeUndefined();
    expect(field.body.rules.purchaseApproval).toBeUndefined();
    expect(field.body.rules.shipTo).toBeDefined();
    expect((await mike.get('/api/business-rules')).body.rules.laborRates).toBeDefined();

    const next = { ...DEFAULT_BUSINESS_RULES.laborRates, withAlmanCents: 30_000 };
    expect((await mike.put('/api/business-rules/laborRates').send(next)).status).toBe(403);
    expect((await ben.put('/api/business-rules/laborRates').send({ ...next, standardCents: -5 })).status).toBe(400);
    expect((await ben.put('/api/business-rules/paymentTerms').send({ ...DEFAULT_BUSINESS_RULES.paymentTerms, standard: { name: 'Bad', milestones: [{ label: 'All', percent: 90, due: 'Now' }] } })).status).toBe(400);
    expect((await ben.put('/api/business-rules/nope').send({})).status).toBe(404);
    const saved = await ben.put('/api/business-rules/laborRates').send(next);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await getBusinessRules(db)).laborRates.withAlmanCents).toBe(30_000);
    const [entry] = await db.select().from(auditLog).where(eq(auditLog.action, 'business_rules.updated'));
    expect(entry).toMatchObject({ entityId: 'laborRates', actorKind: 'user' });
    expect((entry!.before as { withAlmanCents: number }).withAlmanCents).toBe(29_500);
    expect((entry!.after as { withAlmanCents: number }).withAlmanCents).toBe(30_000);

    // Reset to default.
    expect((await ben.delete('/api/business-rules/laborRates')).status).toBe(200);
    expect((await getBusinessRules(db)).laborRates.withAlmanCents).toBe(29_500);

    // Bots: core:read token reads them; a bot token can never write; field tokens get the limited view.
    const t = await token(ben, admin.id, ['core:read']);
    const got = await mcpCall(t, 'business_rules_get', { section: 'shipTo' });
    expect(got.isError, got.text).toBe(false);
    expect(got.json.shipTo.primary.name).toBe('NextFab');
    expect((await bearer(t).put('/api/business-rules/laborRates').send(next)).status).toBe(403);
    const ft = await token(ben, tech.id, ['core:read']);
    expect((await mcpCall(ft, 'business_rules_get', { section: 'laborRates' })).isError).toBe(true);
    expect((await mcpCall(ft, 'business_rules_get', {})).json.orderTiming).toBeDefined();
    const noScope = await token(ben, admin.id, ['crm:read']);
    expect((await mcpCall(noScope, 'business_rules_get', {})).isError).toBe(true);
  });

  it('an invalid stored section falls back to its default', async () => {
    await db.execute(sql`insert into core.business_rules (key, value) values ('orderTiming', '{"standardDaysBefore": "soon"}')`);
    expect((await getBusinessRules(db)).orderTiming.standardDaysBefore).toBe(14);
  });
});
