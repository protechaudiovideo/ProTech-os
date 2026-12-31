// Files (docs/features/files.md, FIL-xxx): permissions, automatic customer and job folders, the two upload paths
// (through the server, straight to Blob) with a fake Blob store, trash and restore and the daily job, documents other
// modules keep, search, and the bot tools.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { agent, app, createUser, db, loggedIn, resetDb } from './helpers';
import { getStorage, setStorage, type FileStorage } from '../../server/platform/files';
import { runJob } from '../../server/platform/jobs';

type Agent = ReturnType<typeof agent>;
type Row = Record<string, unknown>;

class FakeBlob implements FileStorage {
  kind = 'blob' as const;
  objects = new Map<string, { data: Buffer; type: string }>();
  grants: Array<{ key: string; maxBytes: number }> = [];
  async put(key: string, data: Buffer, type: string) {
    if (this.objects.has(key)) throw new Error('exists');
    this.objects.set(key, { data, type });
  }
  async get(key: string) { return this.objects.get(key)?.data ?? null; }
  async delete(key: string) { this.objects.delete(key); }
  async size(key: string) { return this.objects.get(key)?.data.length ?? null; }
  async grantUpload(key: string, opts: { maxBytes: number; validForMs: number }) {
    this.grants.push({ key, maxBytes: opts.maxBytes });
    return `vercel_blob_client_fake_${this.grants.length}`;
  }
  async signedReadUrl(key: string, validForMs: number) {
    return `https://store.private.blob.vercel-storage.com/${key}?sig=fake&until=${Date.now() + validForMs}`;
  }
}

let admin: Agent;
let customerId: string;
let jobId: string;
let otherJobId: string;

async function seed() {
  await createUser({ email: 'ben@example.com', role: 'admin', name: 'Ben' });
  await createUser({ email: 'tech@example.com', role: 'technician', name: 'Alman' });
  await createUser({ email: 'pm@example.com', role: 'project_manager', name: 'Mike' });
  admin = await loggedIn('ben@example.com');
  const [c] = (await db.execute(sql`insert into core.customers (display_name) values ('Smith Residence') returning id`)).rows as Row[];
  customerId = String(c!.id);
  const [j] = (await db.execute(sql`insert into core.projects (name, customer_id) values ('Theater', ${customerId}) returning id`)).rows as Row[];
  jobId = String(j!.id);
  const [k] = (await db.execute(sql`insert into core.projects (name, customer_id) values ('Whole-home audio', ${customerId}) returning id`)).rows as Row[];
  otherJobId = String(k!.id);
}

/** Upload through the plan → bytes → done steps the page uses (local storage: through the server). */
async function upload(a: Agent, at: string, name: string, data: Buffer, contentType = 'application/pdf') {
  const plan = await a.post('/api/drive/uploads').send({ at, name, size: data.length, contentType });
  expect(plan.status, JSON.stringify(plan.body)).toBe(201);
  if (plan.body.mode !== 'server') throw new Error(`expected a server upload, got ${plan.body.mode}`);
  const put = await a.put(plan.body.url).set('Content-Type', 'application/octet-stream').send(data);
  expect(put.status, JSON.stringify(put.body)).toBe(200);
  return String(put.body.id);
}

async function list(a: Agent, at: string) {
  const res = await a.get(`/api/drive/list?at=${encodeURIComponent(at)}`);
  return res;
}

const pdf = (text: string) => Buffer.from(`%PDF-1.4\n${text}\n%%EOF`);

beforeEach(async () => {
  await resetDb();
  await seed();
});

afterEach(() => setStorage(undefined));

describe('Files: permissions', () => {
  it('gives each built-in role its default level and shows Files in the modules list', async () => {
    const levels = (await db.execute(sql`select r.key, rp.level from core.role_permissions rp join core.roles r on r.id = rp.role_id where rp.module = 'drive' order by r.key`)).rows;
    expect(levels).toEqual([
      { key: 'project_manager', level: 'edit' }, { key: 'technician', level: 'view' }, { key: 'virtual_assistant', level: 'edit' },
    ]);
    const tech = await loggedIn('tech@example.com');
    const modules = (await tech.get('/api/modules')).body as Array<{ key: string; level: string }>;
    expect(modules.find((m) => m.key === 'drive')).toMatchObject({ level: 'view' });
  });

  it('technicians browse and add files to customer and job folders, but not company folders; admins-only folders stay hidden', async () => {
    const manuals = await admin.post('/api/drive/folders').send({ at: 'root', name: 'Manuals' });
    expect(manuals.status).toBe(201);
    const hr = await admin.post('/api/drive/folders').send({ at: 'root', name: 'HR', adminsOnly: true });
    expect(hr.status).toBe(201);
    await upload(admin, hr.body.at, 'Payroll 2026.pdf', pdf('payroll'));

    const tech = await loggedIn('tech@example.com');
    const root = await list(tech, 'root');
    expect(root.status).toBe(200);
    expect(root.body.canUpload).toBe(false);
    expect(root.body.folders.map((f: { name: string }) => f.name)).toEqual(['Customers', 'Manuals']);
    expect((await list(tech, hr.body.at)).status).toBe(404);
    expect((await tech.post('/api/drive/folders').send({ at: 'root', name: 'Mine' })).status).toBe(403);
    expect((await tech.post('/api/drive/uploads').send({ at: manuals.body.at, name: 'a.pdf', size: 10, contentType: 'application/pdf' })).status).toBe(403);
    expect((await tech.post('/api/drive/folders').send({ at: 'root', name: 'Sneaky', adminsOnly: true })).status).toBe(403);

    const job = await list(tech, `job:${jobId}`);
    expect(job.body.canUpload).toBe(true);
    const mine = await upload(tech, `job:${jobId}`, 'Rack photo.pdf', pdf('rack'));
    expect((await tech.patch(`/api/drive/files/${mine}`).send({ name: 'Rack front.pdf' })).status).toBe(200);
    // Someone else's file: a technician can open it but not change it.
    const bens = await upload(admin, `job:${jobId}`, 'Drawings.pdf', pdf('drawings'));
    expect((await tech.get(`/api/drive/files/${bens}/content`)).status).toBe(200);
    expect((await tech.patch(`/api/drive/files/${bens}`).send({ name: 'x.pdf' })).status).toBe(403);
    expect((await tech.post(`/api/drive/files/${bens}/trash`)).status).toBe(403);
    const listing = (await list(tech, `job:${jobId}`)).body;
    expect(listing.files.map((f: { name: string; canEdit: boolean }) => [f.name, f.canEdit])).toEqual([['Drawings.pdf', false], ['Rack front.pdf', true]]);

    // HR file: not downloadable by id either (same answer as a missing file).
    const hrFile = (await list(admin, hr.body.at)).body.files[0].id;
    expect((await tech.get(`/api/drive/files/${hrFile}/content`)).status).toBe(404);
    // Project managers (edit) work in company folders but cannot see HR or delete for good.
    const pm = await loggedIn('pm@example.com');
    expect((await pm.post('/api/drive/folders').send({ at: manuals.body.at, name: 'Sonos' })).status).toBe(201);
    expect((await list(pm, hr.body.at)).status).toBe(404);
  });

  it('a role without Files gets nothing, and Files on a customer needs Customers', async () => {
    await createUser({ email: 'none@example.com', role: 'technician' });
    await db.execute(sql`insert into core.user_permission_overrides (user_id, module, level) select id, 'drive', 'none' from core.users where email = 'none@example.com'`);
    const none = await loggedIn('none@example.com');
    expect((await list(none, 'root')).status).toBe(403);
    await db.execute(sql`insert into core.user_permission_overrides (user_id, module, level) select id, 'crm', 'none' from core.users where email = 'pm@example.com'`);
    const pm = await loggedIn('pm@example.com');
    const root = await list(pm, 'root');
    expect(root.body.folders.map((f: { name: string }) => f.name)).not.toContain('Customers');
    expect((await list(pm, `customer:${customerId}`)).status).toBe(404);
  });
});

describe('Files: automatic customer and job folders', () => {
  it('every customer and job has a folder without anyone making it, with the right path', async () => {
    const customers = await list(admin, 'customers');
    expect(customers.body.folders).toContainEqual(expect.objectContaining({ name: 'Smith Residence', at: `customer:${customerId}`, kind: 'customer' }));
    expect((await db.execute(sql`select count(*)::int as n from core.drive_folders`)).rows[0]).toEqual({ n: 0 });

    const customer = await list(admin, `customer:${customerId}`);
    expect(customer.status).toBe(200);
    expect(customer.body.name).toBe('Smith Residence');
    expect(customer.body.folders.map((f: { name: string; at: string }) => [f.name, f.at])).toEqual([['Theater', `job:${jobId}`], ['Whole-home audio', `job:${otherJobId}`]]);
    const job = await list(admin, `job:${jobId}`);
    expect(job.body.breadcrumbs.map((c: { label: string }) => c.label)).toEqual(['Files', 'Customers', 'Smith Residence', 'Theater']);
    await list(admin, `job:${jobId}`);
    const rows = (await db.execute(sql`select kind, customer_id, job_id from core.drive_folders order by kind`)).rows;
    expect(rows).toEqual([{ kind: 'customer', customer_id: customerId, job_id: null }, { kind: 'job', customer_id: null, job_id: jobId }]);

    // A folder made inside the job's folder: its path goes through the job.
    const drawings = await admin.post('/api/drive/folders').send({ at: `job:${jobId}`, name: 'Drawings' });
    const inner = await list(admin, drawings.body.at);
    expect(inner.body.breadcrumbs.map((c: { label: string }) => c.label)).toEqual(['Files', 'Customers', 'Smith Residence', 'Theater', 'Drawings']);
    // Customer and job folders cannot be renamed or trashed.
    const jobFolder = String((await db.execute(sql`select id from core.drive_folders where kind = 'job'`)).rows[0]!.id);
    expect((await admin.patch(`/api/drive/folders/${jobFolder}`).send({ name: 'x' })).status).toBe(404);
    expect((await admin.post(`/api/drive/folders/${jobFolder}/trash`)).status).toBe(404);
    // A job renamed in D-Tools shows its new name.
    await db.execute(sql`update core.projects set name = 'Media room' where id = ${jobId}`);
    expect((await list(admin, `job:${jobId}`)).body.name).toBe('Media room');
    expect((await list(admin, 'nope')).status).toBe(400);
    expect((await list(admin, 'job:00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });

  it('moves files and folders between company, customer and job folders, never a folder into itself', async () => {
    const templates = (await admin.post('/api/drive/folders').send({ at: 'root', name: 'Templates' })).body;
    const sub = (await admin.post('/api/drive/folders').send({ at: templates.at, name: 'Old' })).body;
    const file = await upload(admin, templates.at, 'Scope.pdf', pdf('scope'));
    expect((await admin.post(`/api/drive/files/${file}/move`).send({ to: `job:${jobId}` })).status).toBe(200);
    expect((await list(admin, `job:${jobId}`)).body.files.map((f: { name: string }) => f.name)).toEqual(['Scope.pdf']);
    expect((await list(admin, templates.at)).body.files).toEqual([]);
    expect((await admin.post(`/api/drive/folders/${templates.id}/move`).send({ to: sub.at })).status).toBe(400);
    expect((await admin.post(`/api/drive/folders/${sub.id}/move`).send({ to: `customer:${customerId}` })).status).toBe(200);
    expect((await list(admin, `customer:${customerId}`)).body.folders.map((f: { name: string }) => f.name)).toContain('Old');
    // A technician cannot move a file into a company folder.
    const tech = await loggedIn('tech@example.com');
    const own = await upload(tech, `job:${jobId}`, 'Mine.pdf', pdf('mine'));
    expect((await tech.post(`/api/drive/files/${own}/move`).send({ to: templates.at })).status).toBe(403);
    expect((await tech.post(`/api/drive/files/${own}/move`).send({ to: `job:${otherJobId}` })).status).toBe(200);
  });
});

describe('Files: uploads', () => {
  it('small files go through the server, big files straight to Blob with a token, and big downloads get a signed URL', async () => {
    const blob = new FakeBlob();
    setStorage(blob);
    const small = pdf('small');
    const plan = await admin.post('/api/drive/uploads').send({ at: `job:${jobId}`, name: 'Small.pdf', size: small.length, contentType: 'application/pdf' });
    expect(plan.body).toMatchObject({ mode: 'server' });
    expect(blob.grants).toEqual([]);
    expect((await admin.put(plan.body.url).set('Content-Type', 'application/octet-stream').send(small)).status).toBe(200);
    const smallId = String(plan.body.id);
    const got = await admin.get(`/api/drive/files/${smallId}/content`);
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toContain('application/pdf');
    expect(got.headers['content-disposition']).toMatch(/^inline/);
    expect(Buffer.from(got.body).toString()).toContain('small');
    expect((await admin.get(`/api/drive/files/${smallId}/content?download=1`)).headers['content-disposition']).toMatch(/^attachment/);

    const size = 5 * 1024 * 1024 + 17;
    const big = await admin.post('/api/drive/uploads').send({ at: `job:${jobId}`, name: 'Walkthrough video.mp4', size, contentType: 'video/mp4' });
    expect(big.status).toBe(201);
    expect(big.body).toMatchObject({ mode: 'direct', clientToken: expect.stringMatching(/^vercel_blob_client_/), pathname: expect.stringMatching(/^drive\/\d{4}-\d{2}\/.+\/Walkthrough_video\.mp4$/) });
    expect(blob.grants).toEqual([{ key: big.body.pathname, maxBytes: size }]);
    // Not listed until it has arrived.
    expect((await list(admin, `job:${jobId}`)).body.files.map((f: { name: string }) => f.name)).toEqual(['Small.pdf']);
    expect((await admin.post(big.body.completeUrl)).body.code).toBe('not_received');
    // The server will not take big bodies on Vercel.
    expect((await admin.put(`/api/drive/uploads/${big.body.id}/content`).set('Content-Type', 'application/octet-stream').send(Buffer.alloc(size))).status).toBe(413);
    // The browser sends it to Blob, then says it is done.
    await blob.put(big.body.pathname, Buffer.alloc(size, 1), 'video/mp4');
    expect((await admin.post(big.body.completeUrl)).status).toBe(200);
    const files = (await list(admin, `job:${jobId}`)).body.files;
    expect(files.map((f: { name: string; size: number }) => [f.name, f.size])).toEqual([['Small.pdf', small.length], ['Walkthrough video.mp4', size]]);
    const dl = await admin.get(files[1].url).redirects(0);
    expect(dl.status).toBe(302);
    expect(dl.headers.location).toMatch(/^https:\/\/store\.private\.blob\.vercel-storage\.com\/drive\//);
    // Another person cannot finish someone else's upload, and a technician without access gets no URL.
    const again = await admin.post('/api/drive/uploads').send({ at: 'root', name: 'Big.pdf', size, contentType: 'application/pdf' });
    const tech = await loggedIn('tech@example.com');
    expect((await tech.post(`/api/drive/uploads/${again.body.id}/complete`)).status).toBe(404);
    // Too big.
    expect((await admin.post('/api/drive/uploads').send({ at: 'root', name: 'Huge.mov', size: 3 * 1024 ** 3, contentType: 'video/quicktime' })).status).toBe(413);
  });

  it('a direct upload bigger than announced is refused and removed; unfinished uploads are cleared by the daily job', async () => {
    const blob = new FakeBlob();
    setStorage(blob);
    const size = 6 * 1024 * 1024;
    const plan = (await admin.post('/api/drive/uploads').send({ at: 'root', name: 'Plan.pdf', size, contentType: 'application/pdf' })).body;
    await blob.put(plan.pathname, Buffer.alloc(size + 10), 'application/pdf');
    expect((await admin.post(plan.completeUrl)).status).toBe(413);
    expect(blob.objects.has(plan.pathname)).toBe(false);
    const stale = (await admin.post('/api/drive/uploads').send({ at: 'root', name: 'Stale.pdf', size, contentType: 'application/pdf' })).body;
    await blob.put(stale.pathname, Buffer.alloc(size), 'application/pdf');
    await db.execute(sql`update core.drive_items set created_at = now() - interval '2 days' where id = ${stale.id}`);
    expect((await runJob(db, 'drive-trash')).status).toBe('ok');
    expect(blob.objects.has(stale.pathname)).toBe(false);
    expect((await db.execute(sql`select count(*)::int as n from core.drive_items`)).rows[0]).toEqual({ n: 0 });
  });

  it('local storage takes bigger files through the server (development), and a mismatched size is refused', async () => {
    expect(getStorage().kind).toBe('local');
    const data = Buffer.alloc(5 * 1024 * 1024, 7);
    const id = await upload(admin, 'root', 'Local big.bin', data, 'application/octet-stream');
    const got = await admin.get(`/api/drive/files/${id}/content`);
    expect(got.status).toBe(200);
    expect(got.headers['content-disposition']).toMatch(/^attachment/);
    const plan = (await admin.post('/api/drive/uploads').send({ at: 'root', name: 'x.pdf', size: 100, contentType: 'application/pdf' })).body;
    expect((await admin.put(plan.url).set('Content-Type', 'application/octet-stream').send(Buffer.alloc(10))).status).toBe(400);
  });
});

describe('Files: trash', () => {
  it('trash, restore, delete for good and the 30-day daily job', async () => {
    const blob = new FakeBlob();
    setStorage(blob);
    const manuals = (await admin.post('/api/drive/folders').send({ at: 'root', name: 'Manuals' })).body;
    const sonos = (await admin.post('/api/drive/folders').send({ at: manuals.at, name: 'Sonos' })).body;
    const arc = await upload(admin, sonos.at, 'Arc.pdf', pdf('arc'));
    const loose = await upload(admin, manuals.at, 'Loose.pdf', pdf('loose'));

    expect((await admin.post(`/api/drive/files/${loose}/trash`)).status).toBe(200);
    expect((await list(admin, manuals.at)).body.files).toEqual([]);
    expect((await admin.get(`/api/drive/files/${loose}/content`)).status).toBe(404);
    let trash = (await admin.get('/api/drive/trash')).body.entries;
    expect(trash).toEqual([expect.objectContaining({ type: 'file', name: 'Loose.pdf', where: 'Manuals', deletedByName: 'Ben' })]);
    expect(new Date(trash[0].purgeOn).getTime() - new Date(trash[0].deletedAt).getTime()).toBe(30 * 86_400_000);
    expect((await admin.post(`/api/drive/files/${loose}/restore`)).status).toBe(200);
    expect((await list(admin, manuals.at)).body.files.map((f: { name: string }) => f.name)).toEqual(['Loose.pdf']);

    // A trashed folder hides what is inside it; restoring brings it all back.
    expect((await admin.post(`/api/drive/folders/${sonos.id}/trash`)).status).toBe(200);
    expect((await list(admin, sonos.at)).status).toBe(404);
    expect((await admin.get(`/api/drive/files/${arc}/content`)).status).toBe(404);
    expect((await admin.get('/api/drive/search?q=arc')).body.hits).toEqual([]);
    expect((await admin.post(`/api/drive/folders/${sonos.id}/restore`)).status).toBe(200);
    expect((await list(admin, sonos.at)).body.files.map((f: { name: string }) => f.name)).toEqual(['Arc.pdf']);

    // A file restored while its folder is still in the trash comes back where the folder stood.
    await admin.post(`/api/drive/files/${arc}/trash`);
    await admin.post(`/api/drive/folders/${sonos.id}/trash`);
    expect((await admin.post(`/api/drive/files/${arc}/restore`)).status).toBe(200);
    expect((await list(admin, manuals.at)).body.files.map((f: { name: string }) => f.name)).toEqual(['Arc.pdf', 'Loose.pdf']);

    // Delete for good: Files manage only, and only from the trash.
    const pm = await loggedIn('pm@example.com');
    await admin.post(`/api/drive/files/${loose}/trash`);
    expect((await pm.delete(`/api/drive/files/${loose}`)).status).toBe(403);
    expect((await admin.delete(`/api/drive/files/${arc}`)).status).toBe(404);
    const looseKey = String((await db.execute(sql`select storage_key from core.drive_items where id = ${loose}`)).rows[0]!.storage_key);
    expect((await admin.delete(`/api/drive/files/${loose}`)).status).toBe(200);
    expect(blob.objects.has(looseKey)).toBe(false);

    // The daily job empties what has been in the trash for 30 days, folders with what is inside them.
    // Nothing can be added to a folder in the trash.
    expect((await admin.post('/api/drive/uploads').send({ at: sonos.at, name: 'never.pdf', size: 5, contentType: 'application/pdf' })).status).toBe(404);
    const extra = (await admin.post('/api/drive/folders').send({ at: manuals.at, name: 'Old' })).body;
    const oldFile = await upload(admin, extra.at, 'Old.pdf', pdf('old'));
    const oldKey = String((await db.execute(sql`select storage_key from core.drive_items where id = ${oldFile}`)).rows[0]!.storage_key);
    await admin.post(`/api/drive/folders/${extra.id}/trash`);
    expect((await runJob(db, 'drive-trash')).status).toBe('ok');
    expect((await db.execute(sql`select count(*)::int as n from core.drive_folders where deleted_at is not null`)).rows[0]).toEqual({ n: 2 });
    await db.execute(sql`update core.drive_folders set deleted_at = now() - interval '31 days' where id = ${extra.id}`);
    const out = await runJob(db, 'drive-trash');
    expect(out.detail).toBe('Removed 1 file(s) and 1 folder(s) from the Files trash.');
    expect(blob.objects.has(oldKey)).toBe(false);
    expect((await db.execute(sql`select count(*)::int as n from core.drive_items where id = ${oldFile}`)).rows[0]).toEqual({ n: 0 });
    // Empty the trash now: admins.
    expect((await pm.post('/api/drive/trash/empty')).status).toBe(403);
    expect((await admin.post('/api/drive/trash/empty')).status).toBe(200);
    expect((await admin.get('/api/drive/trash')).body.entries).toEqual([]);
  });

  it('technicians see and restore only what they may change', async () => {
    const tech = await loggedIn('tech@example.com');
    const mine = await upload(tech, `job:${jobId}`, 'Mine.pdf', pdf('m'));
    const bens = await upload(admin, `job:${jobId}`, 'Bens.pdf', pdf('b'));
    await tech.post(`/api/drive/files/${mine}/trash`);
    await admin.post(`/api/drive/files/${bens}/trash`);
    expect((await tech.get('/api/drive/trash')).body.entries.map((e: { name: string }) => e.name)).toEqual(['Mine.pdf']);
    expect((await tech.post(`/api/drive/files/${bens}/restore`)).status).toBe(403);
    expect((await tech.post(`/api/drive/files/${mine}/restore`)).status).toBe(200);
  });
});

describe('Files: documents other modules keep', () => {
  it('shows Sign PDFs, job documents, change-order photos and recordings in the right folder, read-only, each behind its module', async () => {
    const storage = getStorage();
    // Local test storage keeps files between runs and never overwrites: fresh keys each run.
    const run = Date.now().toString(36);
    const kCustomer = `sign/agreements/${run}-customer.pdf`;
    const kCo = `sign/agreements/${run}-co.pdf`;
    const kCoFinal = `sign/agreements/${run}-co-final.pdf`;
    const kFloor = `project-documents/${run}/floor.pdf`;
    await storage.put(kCustomer, pdf('customer agreement'), 'application/pdf');
    await storage.put(kCo, pdf('change order'), 'application/pdf');
    await storage.put(kCoFinal, pdf('change order signed'), 'application/pdf');
    await storage.put(`projects/${kFloor}`, pdf('floor plan'), 'application/pdf');
    const [d1] = (await db.execute(sql`insert into sign.documents (title, status, original_key, original_hash, prepared_key, prepared_hash, page_count, customer_id)
      values ('Design agreement', 'Sent', ${kCustomer}, 'h', ${kCustomer}, 'h', 1, ${customerId}) returning id`)).rows as Row[];
    const [d2] = (await db.execute(sql`insert into sign.documents (title, status, original_key, original_hash, prepared_key, prepared_hash, final_key, final_hash, page_count, customer_id)
      values ('Change order 1: Theater', 'Completed', ${kCo}, 'h', ${kCo}, 'h', ${kCoFinal}, 'h', 1, ${customerId}) returning id`)).rows as Row[];
    await db.execute(sql`insert into sign.documents (title, status, original_key, original_hash, prepared_key, prepared_hash, page_count, customer_id)
      values ('Voided copy', 'Voided', 'k', 'h', 'k', 'h', 1, ${customerId})`);
    const [co] = (await db.execute(sql`insert into core.change_orders (job_id, seq, status) values (${jobId}, 1, 'sent') returning id`)).rows as Row[];
    await db.execute(sql`insert into core.client_documents (kind, ref_id, change_order_id, job_id, customer_id, title, sign_document_id)
      values ('change_order', ${String(co!.id)}, ${co!.id}, ${jobId}, ${customerId}, 'Change order 1', ${d2!.id})`);
    const [pp] = (await db.execute(sql`insert into projects.projects (name, core_project_id) values ('Theater materials', ${jobId}) returning id`)).rows as Row[];
    const [pd] = (await db.execute(sql`insert into projects.project_documents (project_id, file_name, storage_key, category, mime_type, file_size)
      values (${pp!.id}, 'Floor plan.pdf', ${kFloor}, 'Floor Plan', 'application/pdf', 20) returning id`)).rows as Row[];
    const photo = (await admin.post('/api/files?module=projects&entity=change_order_item').set('Content-Type', 'image/png').set('X-Filename', 'wall.png')
      .send(Buffer.from('89504e470d0a1a0a0000', 'hex'))).body;
    await db.execute(sql`insert into core.change_order_items (change_order_id, job_id, kind, description, source, photo_file_id)
      values (${co!.id}, ${jobId}, 'note', 'Move the TV', 'field', ${photo.id})`);

    const customer = (await list(admin, `customer:${customerId}`)).body;
    expect(customer.linked.map((l: { name: string; source: string; note: string }) => [l.name, l.source, l.note])).toEqual([['Design agreement.pdf', 'Sign', 'Sent']]);
    const job = (await list(admin, `job:${jobId}`)).body;
    expect(job.linked.map((l: { name: string; source: string }) => [l.name, l.source]).sort()).toEqual([
      ['Change order 1: Theater (signed).pdf', 'Sign'], ['Floor plan.pdf', 'Projects'], ['wall.png', 'Change orders'],
    ]);
    const signed = job.linked.find((l: { source: string }) => l.source === 'Sign');
    const got = await admin.get(signed.url);
    expect(got.status).toBe(200);
    expect(Buffer.from(got.body).toString()).toContain('change order signed');
    expect(Buffer.from((await admin.get(`/api/drive/linked/projects/${pd!.id}`)).body).toString()).toContain('floor plan');
    // Nothing was copied into Files.
    expect((await db.execute(sql`select count(*)::int as n from core.drive_items`)).rows[0]).toEqual({ n: 0 });

    // A technician has Projects but not Sign: job documents and photos, never the priced PDFs.
    const tech = await loggedIn('tech@example.com');
    const techJob = (await list(tech, `job:${jobId}`)).body;
    expect(techJob.linked.map((l: { source: string }) => l.source).sort()).toEqual(['Change orders', 'Projects']);
    expect((await list(tech, `customer:${customerId}`)).body.linked).toEqual([]);
    expect((await tech.get(signed.url)).status).toBe(404);
    expect((await tech.get(`/api/drive/linked/sign/${d1!.id}`)).status).toBe(404);
    expect((await tech.get('/api/drive/linked/nope/x')).status).toBe(404);

    // Existing links in Files must apply the same OS admin check as Projects itself.
    const originalKey = `project-documents/${run}/original.pdf`;
    await storage.put(`projects/${originalKey}`, pdf('priced proposal'), 'application/pdf');
    const [original] = (await db.execute(sql`insert into projects.project_documents (project_id, file_name, storage_key, category, mime_type, file_size)
      values (${pp!.id}, 'Original.pdf', ${originalKey}, 'Proposal', 'application/pdf', 20) returning id`)).rows as Row[];
    const url = `/api/drive/linked/projects/${original!.id}`;
    expect((await list(tech, `job:${jobId}`)).body.linked).not.toContainEqual(expect.objectContaining({ url }));
    expect((await tech.get(url)).status).toBe(404);
    expect((await tech.get(url + '?download=1')).status).toBe(404);
    expect((await admin.get(url)).status).toBe(200);
  });
});

describe('Files: search', () => {
  it('finds files, folders, customers and jobs by name across places this person may see', async () => {
    const hr = (await admin.post('/api/drive/folders').send({ at: 'root', name: 'HR', adminsOnly: true })).body;
    await upload(admin, hr.at, 'Theater bonus plan.pdf', pdf('x'));
    const drawings = (await admin.post('/api/drive/folders').send({ at: `job:${jobId}`, name: 'Theater drawings' })).body;
    await upload(admin, drawings.at, 'Theater elevation.pdf', pdf('y'));
    const gone = await upload(admin, `job:${jobId}`, 'Theater old.pdf', pdf('z'));
    await admin.post(`/api/drive/files/${gone}/trash`);

    const hits = (await admin.get('/api/drive/search?q=theater')).body.hits as Array<{ type: string; name: string; where: string; at: string }>;
    expect(hits.map((h) => [h.type, h.name, h.where]).sort()).toEqual([
      ['file', 'Theater bonus plan.pdf', 'HR'],
      ['file', 'Theater elevation.pdf', 'Customers › Smith Residence › Theater › Theater drawings'],
      ['folder', 'Theater drawings', 'Customers › Smith Residence › Theater'],
      ['folder', 'Theater', 'Customers › Smith Residence'],
    ]);
    const tech = await loggedIn('tech@example.com');
    const techHits = (await tech.get('/api/drive/search?q=THEATER')).body.hits as Array<{ name: string }>;
    expect(techHits.map((h) => h.name).sort()).toEqual(['Theater', 'Theater drawings', 'Theater elevation.pdf']);
    expect((await tech.get('/api/drive/search?q=smith')).body.hits).toEqual([expect.objectContaining({ name: 'Smith Residence', at: `customer:${customerId}` })]);
    expect((await tech.get('/api/drive/search?q=%25')).body.hits).toEqual([]);
    expect((await tech.get('/api/drive/search?q=t')).body.hits).toEqual([]);
  });
});

describe('Files: bot tools', () => {
  it('drive_list and drive_search read Files with drive:read; admins-only folders never show to tokens', async () => {
    const hr = (await admin.post('/api/drive/folders').send({ at: 'root', name: 'HR', adminsOnly: true })).body;
    await upload(admin, hr.at, 'Salaries.pdf', pdf('s'));
    await upload(admin, `job:${jobId}`, 'Theater wiring.pdf', pdf('w'));
    const bot = await createUser({ email: 'grok@example.com', role: 'admin', name: 'GrokBot' });
    const tok = async (scopes: string[]) => (await admin.post('/api/admin/tokens').send({ name: 'GrokBot', userId: bot.id, scopes })).body.token as string;
    const reader = await tok(['drive:read', 'crm:read']);
    const call = (t: string, name: string, body: object) => request(app).post(`/api/agent/tools/${name}`).set('Authorization', `Bearer ${t}`).send(body);

    const job = await call(reader, 'drive_list', { jobId });
    expect(job.status, JSON.stringify(job.body)).toBe(200);
    expect(job.body.result).toMatchObject({ name: 'Theater', path: 'Files › Customers › Smith Residence › Theater', files: [expect.objectContaining({ name: 'Theater wiring.pdf', addedBy: 'Ben' })] });
    const root = await call(reader, 'drive_list', {});
    expect(root.body.result.folders.map((f: { name: string }) => f.name)).toEqual(['Customers']);
    expect((await call(reader, 'drive_list', { at: hr.at })).status).toBe(404);
    const found = await call(reader, 'drive_search', { query: 'wiring' });
    expect(found.body.result).toEqual([expect.objectContaining({ type: 'file', name: 'Theater wiring.pdf', where: 'Customers › Smith Residence › Theater' })]);
    expect((await call(reader, 'drive_search', { query: 'salaries' })).body.result).toEqual([]);

    // Without drive:read the tools are refused; without crm:read customers' and jobs' folders are out of reach.
    const crmOnly = await tok(['crm:read']);
    expect((await call(crmOnly, 'drive_list', {})).status).toBe(403);
    const driveOnly = await tok(['drive:read']);
    expect((await call(driveOnly, 'drive_list', { jobId })).status).toBe(404);
    // Tokens cannot write through the REST routes without drive:write.
    expect((await request(app).post('/api/drive/folders').set('Authorization', `Bearer ${reader}`).send({ at: `job:${jobId}`, name: 'Bot' })).status).toBe(403);
  });
});

describe('Files MCP organization', () => {
  it('protects hidden locations and records guarded name and parent changes without touching file contents', async () => {
    const bot = await createUser({ email: 'files-bot@example.com', role: 'admin' });
    const tok = async (scopes: string[]) => (await admin.post('/api/admin/tokens')
      .send({ name: 'Files fixture', userId: bot.id, scopes }).expect(201)).body.token as string;
    const reader = await tok(['drive:read']);
    const writer = await tok(['drive:write', 'crm:read']);
    const call = (name: string, body: object, token = writer) => request(app)
      .post('/api/agent/tools/drive_' + name).set('Authorization', 'Bearer ' + token).send(body);
    const tools = async (token: string) => (await request(app).post('/mcp').set('Authorization', 'Bearer ' + token)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).expect(200)).body.result.tools.map((t: { name: string }) => t.name);
    expect(await tools(reader)).not.toContain('drive_create_folder');
    expect(await tools(writer)).toEqual(expect.arrayContaining(['drive_create_folder', 'drive_inspect', 'drive_rename', 'drive_move_file']));
    const target = { at: 'root', name: 'Designs' };
    await call('create_folder', target, reader).expect(403);
    await call('create_folder', { ...target, adminsOnly: true }).expect(400);
    await call('create_folder', { ...target, name: '../Test' }).expect(400);
    const folder = (await call('create_folder', target).expect(200)).body.result;
    await call('create_folder', target).expect(409);
    const hidden = (await admin.post('/api/drive/folders').send({ at: 'root', name: 'Private', adminsOnly: true })).body;
    await call('inspect', { type: 'folder', id: hidden.id }).expect(404);
    await call('create_folder', { at: hidden.at, name: 'Blocked' }).expect(404);
    const label = { type: 'folder', id: folder.id, expectedName: folder.name, expectedParentAt: 'root', name: 'Drawings' };
    const renamed = (await call('rename', label).expect(200)).body.result;
    expect(renamed.path).toBe('Files › Drawings');
    await call('rename', label).expect(409);
    await call('create_folder', { at: 'root', name: 'Field notes' }).expect(200);
    const page = (await call('list', { limit: 1 }, reader).expect(200)).body.result;
    expect(page).toMatchObject({ folders: [{ id: folder.id }], nextFolderOffset: 1 });
    expect((await call('list', { limit: 1, folderOffset: 1 }, reader).expect(200)).body.result)
      .toMatchObject({ folders: [{ name: 'Field notes' }], nextFolderOffset: null });
    const { rows: [file] } = await db.execute<{ id: string }>(sql`insert into core.drive_items
      (name,content_type,size,storage_key) values ('Plans.pdf','application/pdf',128,'fixture-secret') returning id`);
    const args = { id: file!.id, type: 'file' };
    const initial = (await call('inspect', args).expect(200)).body.result;
    expect(initial).toMatchObject({ name: 'Plans.pdf', parentAt: 'root', size: 128 });
    expect(JSON.stringify(initial)).not.toMatch(/fixture-secret|storageKey|url|sha256/i);
    const rename = { ...args, expectedName: initial.name, expectedParentAt: 'root', name: 'Layout.pdf' };
    await call('rename', { ...rename, name: 'Layout.exe' }).expect(400);
    await call('rename', rename).expect(200);
    const move = { id: args.id, expectedName: rename.name, expectedParentAt: 'root', to: renamed.at, expectedDestinationPath: renamed.path };
    await call('move_file', move, reader).expect(403);
    await call('move_file', { ...move, to: hidden.at }).expect(404);
    await call('move_file', { ...move, to: `job:${jobId}` }).expect(403);
    await call('move_file', { ...move, expectedDestinationPath: folder.path }).expect(409);
    await call('move_file', move).expect(200);
    await call('move_file', move).expect(409);
    expect((await call('inspect', args, reader).expect(200)).body.result)
      .toMatchObject({ name: rename.name, path: 'Files › Drawings › Layout.pdf', parentAt: folder.at });
    const { rows } = await db.execute(sql`select storage_key,size::int from core.drive_items where id=${args.id}`);
    expect(rows).toEqual([{ storage_key: 'fixture-secret', size: 128 }]);
    const audit = await db.execute(sql`select action from core.audit_log where actor_kind='bot' and actor_user_id=${bot.id} and module='drive'`);
    const actions = audit.rows.map(r => r.action);
    expect(actions).toEqual(expect.arrayContaining(['drive.folder_created', 'drive.folder_updated', 'drive.file_renamed', 'drive.file_moved', 'tool.drive_move_file']));
    expect(actions.filter(a => a === 'drive.file_moved')).toHaveLength(1);
  });
});
