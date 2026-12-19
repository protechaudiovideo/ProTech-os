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
