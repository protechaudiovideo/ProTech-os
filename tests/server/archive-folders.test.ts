import { beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { companycamPhotos, companycamProjects, customers, photos, projects, properties } from '@shared/schema';
import { imageBytes } from '../../server/datamove/companycam/fake';
import { savePhoto } from '../../server/photos/api';
import { createUser, db, loggedIn, resetDb } from './helpers';

const url = '/api/admin/datamove/companycam/folders';
let admin: Awaited<ReturnType<typeof loggedIn>>;

beforeEach(async () => {
  await resetDb();
  await createUser({ email: 'admin@example.com', role: 'admin' });
  admin = await loggedIn('admin@example.com');
});

async function fixture(ccId = '101', name = 'Dana Hartley', street = '12 North Orchard Lane', withSite = true) {
  const [client] = await db.insert(customers).values({ displayName: name }).returning();
  const customerId = client.id;
  let jobId: string | null = null;
  if (withSite) {
    const [site] = await db.insert(properties).values({
      customerId, address1: street, city: 'Chadds Ford', state: 'PA', postalCode: '19317',
    }).returning();
    const [job] = await db.insert(projects).values({ customerId, propertyId: site.id, name, number: 'J-' + ccId }).returning();
    jobId = job.id;
  }
  const [group] = await db.insert(companycamProjects).values({
    ccId, name, address: { street_address_1: street, city: 'Chadds Ford', state: 'PA', postal_code: '19317' },
    importState: 'done', decision: 'unassigned', ccPhotoCount: 2, verifyState: 'done', verifiedAt: new Date(),
    verifiedLocalCount: 2, verifiedCcCount: 2,
  }).returning();
  const ids: string[] = [];
  for (const id of [ccId + '1', ccId + '2']) {
    const { photoId } = await savePhoto(db, {
      source: 'companycam', sourceRef: 'companycam:photo:' + id, customerId: null, jobId: null,
      takenAt: new Date(), extra: { companycam: { projectId: ccId } }, caption: 'Original caption',
      original: { data: imageBytes(id, 'original'), contentType: 'image/jpeg' },
    });
    await db.insert(companycamPhotos).values({ ccId: id, ccProjectId: ccId, status: 'copied', photoId });
    ids.push(photoId);
  }
  const { body } = await admin.get(url).expect(200);
  const preview = body.groups.find((g: { id: number }) => g.id === group.id);
  expect(preview).toMatchObject({ name, count: 2, revision: expect.any(String) });
  const move = { id: group.id, customerId, jobId, revision: preview.revision };
  return { move, preview, ids };
}

async function originals() {
  return db.select({
    id: photos.id, file: photos.originalFileId, ref: photos.sourceRef, extra: photos.extra,
    caption: photos.caption, taken: photos.takenAt, deleted: photos.deletedAt,
  }).from(photos).orderBy(photos.id);
}

it('assigns a verified project with an exact client, site and job once, preserving every original', async () => {
  const { move, preview } = await fixture();
  const { customerId, jobId } = move;
  expect(preview.suggestions).toContainEqual(expect.objectContaining({ customerId, jobId, reason: 'Name and address' }));
  const before = await originals();
  const result = await admin.post(url).send({ moves: [move] }).expect(200);
  expect(result.body).toMatchObject({ moved: 2, projects: 1 });
  expect(await originals()).toEqual(before);
  const rows = await db.select().from(photos);
  expect(rows).toHaveLength(2);
  for (const photo of rows) expect(photo).toMatchObject({ customerId, jobId });
  expect((await db.select().from(companycamProjects))[0]).toMatchObject({ customerId, jobId, importState: 'done' });
  expect((await admin.get(url)).body).toMatchObject({ total: 0, assigned: 2, groups: [] });
  expect((await admin.post(url).send({ moves: [move] })).status).toBeGreaterThanOrEqual(400);
});

it('offers a name-only client without a property as a manual choice and does not infer a job', async () => {
  const { preview, move } = await fixture('203', 'Sam Mason', '72 Broad Street', false);
  expect(preview.suggestions).toContainEqual(expect.objectContaining({ customerId: move.customerId, jobId: null, reason: 'Name' }));
  await admin.post(url).send({ moves: [move] }).expect(200);
  for (const photo of await db.select().from(photos)) expect(photo).toMatchObject({ customerId: move.customerId, jobId: null });
});

it('rejects non-admin previews and assignments', async () => {
  const { move } = await fixture();
  await createUser({ email: 'tech@example.com', role: 'technician' });
  const tech = await loggedIn('tech@example.com');
  await tech.get(url).expect(403);
  await tech.post(url).send({ moves: [move] }).expect(403);
  expect((await admin.get(url)).body.total).toBe(2);
});

it('rejects stale or unoffered destinations without moving any photos', async () => {
  const { move } = await fixture();
  const [other] = await db.insert(customers).values({ displayName: 'Other Person' }).returning();
  for (const bad of [{ ...move, revision: '0'.repeat(move.revision.length) }, { ...move, customerId: other.id }]) {
    const result = await admin.post(url).send({ moves: [bad] });
    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(result.status).toBeLessThan(500);
  }
  expect((await admin.get(url)).body.total).toBe(2);
});

it('rejects the entire batch if someone has since assigned one photo, preserving the manual change', async () => {
  const first = await fixture();
  const second = await fixture('102', 'Lakeview Dental', '400 Lake Road');
  await db.update(photos).set({ customerId: first.move.customerId }).where(eq(photos.id, second.ids[0]));
  const before = await db.select().from(photos).orderBy(photos.id);
  const result = await admin.post(url).send({ moves: [first.move, second.move] });
  expect(result.status).toBeGreaterThanOrEqual(400);
  expect(result.status).toBeLessThan(500);
  expect(await db.select().from(photos).orderBy(photos.id)).toEqual(before);
  for (const group of await db.select().from(companycamProjects)) expect(group.decision).toBe('unassigned');
});

it('does not preselect opposite street directions, mismatched units, or a different ZIP', async () => {
  const { move } = await fixture();
  for (const patch of [{address1:'12 South Orchard Lane'}, {address1:'12 North Orchard Lane',address2:'Suite 2'}, {address2:null, postalCode:'19310'}]) {
    await db.update(properties).set(patch).where(eq(properties.customerId,move.customerId));
    const {body} = await admin.get(url).expect(200);
    expect(body.groups[0].suggestions.some((s: {reason:string})=>s.reason==='Name and address')).toBe(false);
    await admin.post(url).send({moves:[move]}).expect(409);
  }
});

it('leaves a shared address for individual review', async () => {
  await fixture();
  const [other] = await db.insert(customers).values({displayName:'Another family'}).returning();
  await db.insert(properties).values({customerId:other.id,address1:'12 N Orchard Ln',city:'Chadds Ford',state:'PA',postalCode:'19317'});
  const { body } = await admin.get(url).expect(200);
  expect(body.groups[0].suggestions.some((s: {reason:string})=>s.reason==='Name and address')).toBe(false);
});

async function assignedFixture() {
  const { move, ids } = await fixture();
  const before = await originals();
  await admin.post(url).send({ moves: [move] }).expect(200);
  const { body } = await admin.get(url).expect(200);
  expect(body.history).toHaveLength(1);
  expect(body.history[0]).toMatchObject({
    id: move.id, revision: expect.any(String), count: 2, name: 'Dana Hartley',
    address: expect.stringContaining('Orchard'), label: expect.stringContaining('Hartley'),
  });
  return { move, ids, before, undo: { id: move.id, revision: body.history[0].revision as string } };
}

it('allows an admin to return an organized group to the archive without losing its originals', async () => {
  const { move, before, undo } = await assignedFixture();
  await createUser({ email: 'tech@example.com', role: 'technician' });
  const tech = await loggedIn('tech@example.com');
  await tech.post(url + '/undo').send(undo).expect(403);
  await admin.post(url + '/undo').send(undo).expect(200);
  expect(await originals()).toEqual(before);
  for (const photo of await db.select().from(photos)) expect(photo).toMatchObject({ customerId: null, jobId: null });
  expect((await db.select().from(companycamProjects))[0]).toMatchObject({
    id: move.id, decision: 'unassigned', customerId: null, jobId: null, importState: 'done',
  });
  const { body } = await admin.get(url).expect(200);
  expect(body).toMatchObject({ total: 2, assigned: 0, history: [], groups: [{ id: move.id, count: 2 }] });
  await admin.post(url + '/undo').send(undo).expect(409);
});

it('rejects a stale undo and does not overwrite later photo edits or a prior manual resolution', async () => {
  const { move, ids, undo } = await assignedFixture();
  await admin.post(url + '/undo').send({ ...undo, revision: '0'.repeat(64) }).expect(409);
  await db.update(companycamProjects).set({ note: 'Previously resolved by a manager.' }).where(eq(companycamProjects.id, move.id));
  expect((await admin.get(url)).body.history).toHaveLength(0);
  await admin.post(url + '/undo').send(undo).expect(409);
  await db.update(companycamProjects).set({ note: 'Assigned in Photos after recovery.' }).where(eq(companycamProjects.id, move.id));
  await db.update(photos).set({ jobId: null }).where(eq(photos.id, ids[1]));
  const manual = await db.select().from(photos).orderBy(photos.id);
  await admin.post(url + '/undo').send(undo).expect(409);
  expect(await db.select().from(photos).orderBy(photos.id)).toEqual(manual);
  expect((await db.select().from(companycamProjects))[0]).toMatchObject({
    decision: 'resolved', customerId: move.customerId, jobId: move.jobId,
  });
});

it.each(['Morgan Pierce', 'Westlake Dental', '371 Sycamore Drive'])(
  'supports a reviewed manual destination found by “%s” and rejects a lookup for a different client',
  async lookup => {
    const [other] = await db.insert(customers).values({ displayName: 'Morgan Pierce', companyName: 'Westlake Dental' }).returning();
    await db.insert(properties).values({ customerId: other.id, address1: '371 Sycamore Drive', city: 'Kingston', state: 'PA', postalCode: '18704' });
    const { move, preview } = await fixture();
    expect(preview.suggestions).not.toContainEqual(expect.objectContaining({ customerId: other.id }));
    const choice = { ...move, customerId: other.id, jobId: null };
    for (const bad of [choice, { ...choice, lookup: 'Mo' }, { ...choice, lookup: 'Dana Hartley' }, { ...choice, jobId: move.jobId, lookup }]) {
      const result = await admin.post(url).send({ moves: [bad] });
      expect([400, 409, 422]).toContain(result.status);
    }
    expect((await admin.get(url)).body.total).toBe(2);
    await admin.post(url).send({ moves: [{ ...choice, lookup }] }).expect(200);
    for (const photo of await db.select().from(photos)) expect(photo).toMatchObject({ customerId: other.id, jobId: null });
  },
);

it('shows separate original sites for one client and keeps stale album links scoped', async () => {
  const {move}=await fixture('210','Dana Hartley','12 North Orchard Lane',false);
  const {move:other}=await fixture('211','Second site','22 East Street',false);
  await admin.post(url).send({moves:[move,{...other,customerId:move.customerId,lookup:'Dana Hartley'}]}).expect(200);
  const directory=await admin.get('/api/photos/projects').expect(200);
  expect(directory.body.projects).toHaveLength(2);
  for (const id of ['210','211']) {
    const album=await admin.get('/api/photos/projects/archive-'+id).expect(200);
    expect(album.body).toMatchObject({kind:'archive',customerId:move.customerId,count:2});
    const scope='/api/photos?originalProjectId='+id;
    expect((await admin.get(scope)).body.total).toBe(0);
    expect((await admin.get(scope+'&noJob=1&customerId='+move.customerId)).body.total).toBe(2);
    expect((await admin.get(scope+'&noJob=1&customerId='+other.customerId)).body.total).toBe(0);
  }
  // The direct folder excludes named sites. The CRM client's no-job tab still includes both.
  expect((await admin.get('/api/photos/projects/customer-'+move.customerId)).body.count).toBe(0);
  expect((await admin.get('/api/photos?noJob=1&customerId='+move.customerId)).body.total).toBe(4);
});

it('uses the original job site ahead of a client billing address until a job property is specified', async () => {
  const {move}=await fixture('320','River Office','25 River Street',false);
  const [billing]=await db.insert(properties).values({
    customerId:move.customerId,address1:'16 Hill Road',city:'Chadds Ford',isBilling:true,
  }).returning();
  const [job]=await db.insert(projects).values({customerId:move.customerId,name:'Site visit',number:'J-320'}).returning();
  const {body}=await admin.get(url).expect(200);
  await admin.post(url).send({moves:[{...move,jobId:job.id,revision:body.groups[0].revision}]}).expect(200);
  const path='/api/photos/projects/job-'+job.id;
  expect((await admin.get(path).expect(200)).body.address).toContain('25 River Street');
  expect((await admin.get('/api/photos/projects?q=River%20Street').expect(200)).body.total).toBe(1);
  await db.update(projects).set({propertyId:billing.id}).where(eq(projects.id,job.id));
  expect((await admin.get(path).expect(200)).body.address).toContain('16 Hill Road');
});

it('lets only an admin name an archive album, keeps both names searchable and preserves the source', async () => {
  const { move } = await fixture();
  const before = await originals();
  const [ledger] = await db.select().from(companycamProjects);
  const { body } = await admin.get(url).expect(200);
  expect(body.albums).toMatchObject([{
    id: move.id, name: ledger.name, address: expect.stringContaining('12 North Orchard Lane'),
    client: null, title: '', site: '', company: false, revision: expect.any(String),
  }]);
  const title = 'Garden Showroom';
  const site = '94 West Lane, Chadds Ford, PA';
  const edit = { id: move.id, revision: body.albums[0].revision, title, site, company: false };
  await createUser({ email: 'tech@example.com', role: 'technician' });
  const tech = await loggedIn('tech@example.com');
  await tech.post(url + '/album').send(edit).expect(403);
  expect((await admin.post(url + '/album').send(edit).expect(200)).body).toMatchObject({ saved: true });
  await admin.post(url + '/album').send({ ...edit, title: 'Stale replacement' }).expect(409);
  const header = { key: 'archive-101', name: title, address: site, count: 2, customerId: null, jobId: null };
  expect((await admin.get('/api/photos/projects/archive-101').expect(200)).body).toMatchObject(header);
  for (const q of [ledger.name, title]) {
    const directory = await admin.get('/api/photos/projects').query({ q }).expect(200);
    expect(directory.body).toMatchObject({ total: 1, projects: [header] });
  }
  const current = (await admin.get(url).expect(200)).body.albums[0];
  expect(current).toMatchObject({ name: ledger.name, address: body.albums[0].address, title, site, company: false });
  expect(current.revision).not.toBe(edit.revision);
  expect((await db.select().from(companycamProjects))[0]).toMatchObject({
    ccId: ledger.ccId, name: ledger.name, address: ledger.address, decision: 'unassigned',
  });
  expect(await originals()).toEqual(before);
});

it('filters company albums separately and never treats client or job folders as internal', async () => {
  const internal = await fixture();
  const client = await fixture('102', 'Sam Mason', '72 Broad Street', false);
  const job = await fixture('103', 'Lakeview Dental', '400 Lake Road');
  await admin.post(url).send({ moves: [client.move, job.move] }).expect(200);
  const { albums } = (await admin.get(url).expect(200)).body;
  expect(albums).toHaveLength(2);
  const unassigned = albums.find((a: { id: number }) => a.id === internal.move.id);
  const linked = albums.find((a: { id: number }) => a.id === client.move.id);
  expect(unassigned).toMatchObject({ client: null, company: false });
  expect(linked).toMatchObject({ client: expect.stringContaining('Sam Mason'), company: false });
  const company = '/api/photos/projects?scope=company';
  expect((await admin.get(company).expect(200)).body.total).toBe(0);
  const rename = { id: linked.id, revision: linked.revision, title: 'Broad Street Studio', site: '72 Broad Street' };
  const denied = await admin.post(url + '/album').send({ ...rename, company: true });
  expect([400, 409, 422]).toContain(denied.status);
  await admin.post(url + '/album').send({ ...rename, company: false }).expect(200);
  expect((await admin.get('/api/photos/projects/archive-102').expect(200)).body).toMatchObject({
    name: rename.title, address: rename.site, customerId: client.move.customerId, count: 2,
  });
  await admin.post(url + '/album').send({
    id: unassigned.id, revision: unassigned.revision, title: 'Warehouse', site: '', company: true,
  }).expect(200);
  expect((await admin.get(company).expect(200)).body).toMatchObject({
    total: 1, projects: [{ key: 'archive-101', name: 'Warehouse', customerId: null, count: 2 }],
  });
  const updated = (await admin.get(url).expect(200)).body.albums;
  expect(updated).toContainEqual(expect.objectContaining({ id: internal.move.id, company: true }));
  expect(updated).toContainEqual(expect.objectContaining({ id: client.move.id, company: false }));
});

it('combines same-name sites without overwriting imported details or letting recovery undo the move', async () => {
  const first = await fixture('401', 'Two Sites', '1 Hill Road', false);
  const next = await fixture('402', 'Two Sites', '9 Hill Road', false);
  const client = first.move.customerId;
  // Creating the second same-name client invalidates the original suggestions.
  const { groups } = (await admin.get(url).expect(200)).body;
  const moves = groups.map((g:{id:number; revision:string}) => ({
    id:g.id, revision:g.revision, customerId:client, jobId:null, lookup:'Two Sites',
  }));
  await admin.post(url).send({moves}).expect(200);
  const before = await originals();
  const body = { ids:first.ids, folderKey:'archive-402' };
  await admin.post('/api/photos/move').send(body).expect(200);
  expect(await originals()).toEqual(before);
  await admin.get('/api/photos/projects/archive-401').expect(404);
  const dest = await admin.get('/api/photos/projects/archive-402').expect(200);
  expect(dest.body).toMatchObject({count:4, address:expect.stringContaining('9 Hill Road'), customerId:client});
  const scope = '/api/photos?noJob=1&customerId='+client;
  expect((await admin.get(scope+'&originalProjectId=402')).body.total).toBe(4);
  expect((await admin.get(scope+'&originalProjectId=401')).body.total).toBe(0);
  expect((await admin.get(scope+'&folderOnly=1')).body.total).toBe(0);
  expect((await admin.get(url)).body.history).toEqual([]);
  await admin.post('/api/photos/move').send({ids:next.ids,folderKey:'archive-401'}).expect(404);
  expect((await admin.get(scope+'&originalProjectId=402')).body.total).toBe(4);
});

it('keeps CompanyCam source IDs separate from the chosen company folder and updates facets', async () => {
  const from = await fixture('501', 'West');
  const target = await fixture('502', 'East');
  const album = (await admin.get(url)).body.albums.find((a:{id:number})=>a.id===target.move.id);
  await admin.post(url+'/album').send({id:album.id,revision:album.revision,company:true,title:'Office',site:''}).expect(200);
  const before = await originals();
  await admin.post('/api/photos/move').send({ids:from.ids,folderKey:'archive-502'}).expect(200);
  expect(await originals()).toEqual(before);
  expect((await admin.get('/api/photos/projects?scope=company')).body.projects).toMatchObject([{name:'Office',count:4}]);
  expect((await admin.get('/api/photos/facets?noJob=1&noCustomer=1')).body.originalProjects).toMatchObject([{id:'502',count:4}]);
  expect((await admin.get('/api/photos?originalProjectId=501')).body.total).toBe(0);
  expect((await admin.get('/api/photos?originalProjectId=502')).body.total).toBe(4);
  expect((await admin.get(url)).body.groups).toEqual([]);
});
