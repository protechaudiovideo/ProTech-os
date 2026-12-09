// Sign module: the rest of the feature list (docs/features/sign.md, "Feature → test map"), one or
// more tests per SGN feature that sign.test.ts does not already assert.
import { describe, expect, it } from 'vitest';
import request, { type Test } from 'supertest';
import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { eq } from 'drizzle-orm';
import { PDFDocument, PDFName } from 'pdf-lib';
import { signAudit, signContacts, signDocuments, signEmailJobs, signFields, signRecipients, signTemplates, signUploads } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import type { EmailMessage } from '../../server/platform/email';
import { getStorage } from '../../server/platform/files';
import { runReminders } from '../../server/sign/mail';
import { hash, verifyChain } from '../../server/sign/core';
import { unseal } from '../../server/lib/seal';
import { agent, app, createUser, db, loggedIn } from './helpers';
import { PNG, SETTINGS, draft, finish, linkFor, pdf, rid, setup, upload, useSignTestEnv, type Agent } from './sign-fixtures';

useSignTestEnv();

const NOTIFY = 'office@protech.example';
/** Runs with SIGN_NOTIFY_EMAIL set (it replaces the Replit app's ADMIN_EMAIL). */
async function withNotify(fn: () => Promise<void>) {
  process.env.SIGN_NOTIFY_EMAIL = NOTIFY;
  resetEnvCache();
  try {
    await fn();
  } finally {
    delete process.env.SIGN_NOTIFY_EMAIL;
    resetEnvCache();
  }
}

const act = (a: Agent, id: string, body: object) => a.post(`/api/sign/documents/${id}/actions`).send(body);
const send = (a: Agent, id: string) => act(a, id, { action: 'send' });
const theDoc = async (id?: string) => (await db.select().from(signDocuments).where(id ? eq(signDocuments.id, id) : undefined))[0]!;
const actions = async (documentId: string) => (await db.select().from(signAudit).where(eq(signAudit.documentId, documentId)).orderBy(signAudit.sequence)).map((e) => e.action);
const auditRows = (action: string) => db.select().from(signAudit).where(eq(signAudit.action, action)).orderBy(signAudit.sequence);
const jobs = (kind?: string) => db.select().from(signEmailJobs).where(kind ? eq(signEmailJobs.kind, kind) : undefined).orderBy(signEmailJobs.createdAt);
const payload = (job: { payload: string | null }) => unseal<EmailMessage>(job.payload!, {} as EmailMessage);
const stored = async (key: string) => (await getStorage().get(key))!;

/** Buffers a binary response (PDF, ZIP) into res.body. */
function binary(req: Test) {
  return req.buffer(true).parse((res, cb) => {
    const stream = res as unknown as NodeJS.ReadableStream;
    const chunks: Buffer[] = [];
    stream.on('data', (c: Buffer) => chunks.push(c));
    stream.on('end', () => cb(null, Buffer.concat(chunks)));
  });
}

/** Every line of text in a PDF, as a signer or auditor would read it. */
async function pdfText(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), disableFontFace: true, verbosity: 0 }).promise;
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    for (const item of content.items) if ('str' in item) out.push(item.str);
  }
  return out.join('\n');
}

/** Reads a ZIP into name → bytes (enough for the backup archive: stored or deflated entries). */
function unzip(buf: Buffer) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const skip = nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = offset + 30 + buf.readUInt16LE(offset + 26) + buf.readUInt16LE(offset + 28);
    const data = buf.subarray(start, start + size);
    if (!name.endsWith('/')) files.set(name, method === 8 ? inflateRawSync(data) : Buffer.from(data));
    p += 46 + skip;
  }
  return files;
}

describe('staff access and the shared workspace (SGN-001..003)', () => {
  it('refuses every staff route without a login (401) and without Sign access (403)', async () => {
    const id = randomUUID();
    const routes: Array<['get' | 'post' | 'put' | 'delete', string]> = [
      ['get', '/api/sign/dashboard'], ['get', '/api/sign/documents'], ['post', '/api/sign/uploads'], ['put', `/api/sign/uploads/${id}/content`], ['post', '/api/sign/documents'],
      ['get', `/api/sign/documents/${id}`], ['put', `/api/sign/documents/${id}`], ['delete', `/api/sign/documents/${id}`], ['get', `/api/sign/documents/${id}/audit`],
      ['get', `/api/sign/documents/${id}/pdf`], ['get', `/api/sign/documents/${id}/certificate`], ['post', `/api/sign/documents/${id}/actions`],
      ['get', '/api/sign/contacts'], ['post', '/api/sign/contacts'], ['delete', `/api/sign/contacts/${id}`],
      ['get', '/api/sign/templates'], ['post', '/api/sign/templates'], ['post', `/api/sign/templates/${id}/use`], ['delete', `/api/sign/templates/${id}`],
      ['get', '/api/sign/settings'], ['put', '/api/sign/settings'], ['get', '/api/sign/email-events'], ['get', '/api/sign/export'],
    ];
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const tech = await loggedIn('tech@example.com');
    const anon = agent();
    const call = (a: Agent, m: string, url: string) => (m === 'get' ? a.get(url) : m === 'post' ? a.post(url).send({}) : m === 'put' ? a.put(url).send({}) : a.delete(url));
    for (const [m, url] of routes) {
      expect((await call(anon, m, url)).status, `${m} ${url} signed out`).toBe(401);
      expect((await call(tech, m, url)).status, `${m} ${url} as a technician`).toBe(403);
    }
  });

  it('project managers, virtual assistants and admins share one workspace', async () => {
    const { a, doc } = await setup();
    await createUser({ email: 'va@example.com', role: 'virtual_assistant' });
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const va = await loggedIn('va@example.com');
    const admin = await loggedIn('admin@example.com');
    expect((await va.get('/api/sign/documents')).body.map((d: { id: string }) => d.id)).toEqual([doc.id]);
    expect((await send(va, doc.id)).status).toBe(200); // the VA sends the PM's draft
    expect((await admin.get(`/api/sign/documents/${doc.id}`)).body.status).toBe('Sent');
    await admin.post('/api/sign/contacts').send({ name: 'Zed Admin', email: 'zed@example.com', role: 'Other' });
    expect((await a.get('/api/sign/contacts')).body.map((c: { email: string }) => c.email)).toContain('zed@example.com');
  });
});

describe('uploads (SGN-005, SGN-006, SGN-008)', () => {
  it("refuses another user's upload and one over an hour old, deletes the raw upload, and uses the default expiry", async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    await createUser({ email: 'va@example.com', role: 'virtual_assistant' });
    const a = await loggedIn('pm@example.com');
    const b = await loggedIn('va@example.com');
    await a.put('/api/sign/settings').send({ ...SETTINGS, expirationDays: 12 });
    const bytes = await pdf();
    const u = (await a.post('/api/sign/uploads').send({ name: 'c.pdf', size: bytes.length, contentType: 'application/pdf' })).body;
    expect((await b.put(u.url).set('Content-Type', 'application/octet-stream').send(bytes)).body.error).toBe('Upload session not found or already used.');
    await a.put(u.url).set('Content-Type', 'application/octet-stream').send(bytes);
    expect((await b.post('/api/sign/documents').send({ uploadId: u.uploadId, title: 'x' })).body.error).toBe('Upload session not found or already used.');
    await db.update(signUploads).set({ createdAt: new Date(Date.now() - 3601_000) }).where(eq(signUploads.id, u.uploadId));
    expect((await a.post('/api/sign/documents').send({ uploadId: u.uploadId, title: 'x' })).body.error).toBe('Upload session not found or already used.');
    expect((await upload(a, bytes, 'c.pdf', 'x'.repeat(201))).status).toBe(400);

    const res = await upload(a, bytes);
    expect(res.status).toBe(201);
    expect(res.body.expirationDays).toBe(12); // from Settings
    const used = await db.select().from(signUploads).where(eq(signUploads.consumed, true));
    expect(used).toHaveLength(1);
    expect(await getStorage().get(used[0]!.storageKey)).toBeNull(); // A-SGN-14: the raw upload is gone
  });

  it('refuses password-protected, truncated and oversized-page PDFs, and flattens forms, scripts and the crop box', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const a = await loggedIn('pm@example.com');
    const damaged = 'Cannot read this PDF. Password-protected or damaged PDFs are not supported.';
    const locked = await PDFDocument.create();
    locked.addPage();
    (locked.context.trailerInfo as { Encrypt?: unknown }).Encrypt = locked.context.obj({ Filter: 'Standard', V: 1, R: 2 });
    expect((await upload(a, Buffer.from(await locked.save()))).body.error).toBe(damaged);
    expect((await upload(a, (await pdf()).subarray(0, 200))).body.error).toBe(damaged);
    const huge = await PDFDocument.create();
    huge.addPage([15000, 500]);
    expect((await upload(a, Buffer.from(await huge.save()))).body.error).toBe('Unsupported PDF page dimensions.');

    const src = await PDFDocument.create();
    const page = src.addPage([612, 792]);
    page.drawText('Agreement', { x: 60, y: 700 });
    src.getForm().createTextField('client.name').addToPage(page, { x: 50, y: 600, width: 200, height: 20 });
    src.addJavaScript('hello', 'app.alert("hi")');
    page.setCropBox(50, 100, 400, 500);
    expect((await upload(a, Buffer.from(await src.save()))).status).toBe(201);
    const d = await theDoc();
    const prepared = await PDFDocument.load(await stored(d.preparedKey));
    expect(prepared.catalog.has(PDFName.of('AcroForm'))).toBe(false); // no form
    expect(prepared.catalog.has(PDFName.of('Names'))).toBe(false); // no scripts or attachments
    expect(prepared.getPage(0).node.Annots()?.size() ?? 0).toBe(0); // no widgets or actions
    expect([prepared.getPage(0).getWidth(), prepared.getPage(0).getHeight()]).toEqual([400, 500]); // crop box baked in
    const original = await PDFDocument.load(await stored(d.originalKey));
    expect(original.getForm().getFields()).toHaveLength(1); // the original is kept as uploaded
  });

  // Was a port bug (fixed): a page with no content stream (a truly blank page, valid PDF) makes embedPage throw
  // "Can't embed page with missing Contents" in server/sign/files.ts prepareFile, so the upload is a 500.
  it('accepts a PDF whose blank page has no content stream', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const a = await loggedIn('pm@example.com');
    const blank = await PDFDocument.create();
    blank.addPage([612, 792]).drawText('Page 1', { x: 50, y: 700 });
    blank.addPage([612, 792]); // nothing drawn
    const res = await upload(a, Buffer.from(await blank.save()));
    expect(res.status).toBe(201);
    expect(res.body.pageCount).toBe(2);
  });

  // Was a port bug (fixed): pdf-lib loads some broken files without complaint and only fails on getPageCount(), which
  // is outside the try in server/sign/files.ts prepareFile, so the user gets a 500 "Something went wrong."
  it('refuses a PDF with a header but no body with the clear "damaged" message', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const a = await loggedIn('pm@example.com');
    const res = await upload(a, Buffer.from('%PDF-1.7\n%garbage\n'));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Cannot read this PDF. Password-protected or damaged PDFs are not supported.');
  });
});

describe('the draft (SGN-009..014)', () => {
  it('saves all six field types with their exact positions, and refuses bad drafts', async () => {
    const { a, doc, recipients } = await setup();
    const put = (body: object) => a.put(`/api/sign/documents/${doc.id}`).send(body);
    const r = recipients[0]!;
    const types = ['signature', 'initials', 'date', 'text', 'checkbox', 'name'];
    const fields = types.map((type, i) => ({ id: rid(), recipientId: r.id, type, page: 2, x: 0.123456, y: 0.1 + i * 0.1, width: 0.2, height: 0.05, required: type !== 'checkbox', label: `L${i}` }));
    const saved = await put({ ...draft(recipients), fields });
    expect(saved.status).toBe(200);
    expect(saved.body.fields.map((f: { type: string }) => f.type).sort()).toEqual([...types].sort());
    expect(saved.body.fields.find((f: { type: string }) => f.type === 'signature')).toMatchObject({ page: 2, x: 0.123456, y: 0.1, width: 0.2, height: 0.05, required: true, label: 'L0' });

    const twentyOne = Array.from({ length: 21 }, (_, i) => ({ id: rid(), name: `P${i}`, email: `p${i}@example.com` }));
    expect((await put(draft(twentyOne))).status).toBe(400); // at most 20 recipients
    expect((await put(draft([{ id: 'not-a-uuid', name: 'A', email: 'a@example.com' }]))).body.error).toMatch(/Invalid recipient identifier/);
    const dupIds = draft(recipients);
    dupIds.fields[1]!.id = dupIds.fields[0]!.id;
    expect((await put(dupIds)).body.error).toBe('Duplicate field or recipient identifiers.');
    const zero = draft(recipients);
    zero.fields[0]!.width = 0;
    expect((await put(zero)).body.error).toBe('A field has invalid placement or recipient.');
    const stranger = draft(recipients);
    stranger.fields[0]!.recipientId = rid();
    expect((await put(stranger)).body.error).toBe('A field has invalid placement or recipient.');
    const badType = draft(recipients);
    badType.fields[0]!.type = 'stamp';
    expect((await put(badType)).status).toBe(400);
    const longLabel = draft(recipients);
    longLabel.fields[0]!.label = 'x'.repeat(121);
    expect((await put(longLabel)).status).toBe(400);

    const before = await theDoc();
    const savesBefore = (await actions(doc.id)).filter((x) => x === 'Draft saved').length;
    const res = await put(draft([{ ...r, email: '  Jane@Example.COM ' }]));
    expect(res.body.recipients[0].email).toBe('jane@example.com'); // trimmed and lower-cased
    expect((await theDoc()).version).toBe(before.version + 1);
    expect((await actions(doc.id)).filter((x) => x === 'Draft saved')).toHaveLength(savesBefore + 1);
  });

  it("keeps the message and the document's own expiry, and uses them when sending", async () => {
    const { a, doc, recipients } = await setup();
    const put = (extra: object) => a.put(`/api/sign/documents/${doc.id}`).send(draft(recipients, extra));
    expect((await put({ message: 'x'.repeat(5001) })).status).toBe(400);
    expect((await put({ expirationDays: 0 })).status).toBe(400);
    expect((await put({ expirationDays: 366 })).status).toBe(400);
    expect((await put({ expirationDays: null })).body.expirationDays).toBe(30); // blank keeps the current value
    expect((await put({ message: 'Line one\nLine two', expirationDays: 7 })).body).toMatchObject({ message: 'Line one\nLine two', expirationDays: 7 });
    expect((await send(a, doc.id)).status).toBe(200);
    const d = await theDoc();
    expect(d.expiresAt!.getTime() - d.sentAt!.getTime()).toBeCloseTo(7 * 86_400_000, -5);
    const invitation = payload((await jobs('invitation'))[0]!);
    expect(invitation.text).toContain('Line one\nLine two');
    expect(invitation.html).toContain('Line one<br>Line two');
    const token = await linkFor(a, doc.id, recipients[0]!.id);
    expect((await request(app).get(`/api/public/sign/${token}`)).body.message).toBe('Line one\nLine two');
  });
});

describe('sending and links (SGN-016..018, SGN-036)', () => {
  it('refuses to send without real recipients, when the prepared PDF has changed, or twice', async () => {
    const { a, doc, recipients } = await setup();
    const put = (people: Parameters<typeof draft>[0]) => a.put(`/api/sign/documents/${doc.id}`).send(draft(people));
    const noRecipients = 'Add a name and valid email for every recipient.';
    await put([]);
    expect((await send(a, doc.id)).body.error).toBe(noRecipients);
    await put([{ ...recipients[0]!, name: '' }]);
    expect((await send(a, doc.id)).body.error).toBe(noRecipients);
    await put([{ ...recipients[0]!, email: 'not-an-email' }]);
    expect((await send(a, doc.id)).body.error).toBe(noRecipients);
    await put([{ ...recipients[0]!, email: '' }]); // a blank email is kept as a hidden placeholder
    expect((await send(a, doc.id)).body.error).toBe(noRecipients);

    await put(recipients);
    const d = await theDoc();
    await db.update(signDocuments).set({ preparedHash: '0'.repeat(64) });
    const changed = await send(a, doc.id);
    expect(changed.status).toBe(409);
    expect(changed.body.error).toBe('Document integrity verification failed.');
    await db.update(signDocuments).set({ preparedHash: d.preparedHash });

    expect((await send(a, doc.id)).status).toBe(200);
    const [sentEvent] = await auditRows('Sent');
    expect(sentEvent).toMatchObject({ actor: 'pm@example.com', detail: 'Signing invitations queued for durable delivery.' });
    const again = await send(a, doc.id);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('Document has already been sent.');
  });

  it('a copied link is a 43-character token stored only as its hash; it emails nothing and cancels the old invitation', async () => {
    const { a, doc, recipients } = await setup();
    await send(a, doc.id);
    expect((await jobs()).map((j) => j.status)).toEqual(['Queued']);
    const res = await act(a, doc.id, { action: 'link', recipientId: recipients[0]!.id });
    expect(res.body.url).toMatch(/^https:\/\/os\.example\.test\/sign\/[A-Za-z0-9_-]{43}$/);
    const token = (res.body.url as string).split('/sign/')[1]!;
    const rows = await db.select().from(signRecipients);
    expect(rows[0]!.tokenHash).toBe(hash(token));
    expect(JSON.stringify(rows)).not.toContain(token);
    // The queued invitation carried the old link: it is cancelled and wiped, and nothing new is emailed.
    expect((await jobs()).map((j) => [j.kind, j.status, j.payload])).toEqual([['invitation', 'Cancelled', null]]);
    expect((await auditRows('Signing link issued')).at(-1)!.detail).toMatch(/Link shown to staff to share; not emailed\.$/);
    expect((await act(a, doc.id, { action: 'link', recipientId: rid() })).body.error).toBe('No eligible recipient selected.');
  });

  it('a link stops working at expiry; after completion it still opens as "already signed"', async () => {
    const jane = { id: rid(), name: 'Jane Smith', email: 'jane@example.com' };
    const bob = { id: rid(), name: 'Bob Jones', email: 'bob@example.com' };
    const { a, doc } = await setup({ recipients: [jane, bob] });
    await send(a, doc.id);
    const tJane = await linkFor(a, doc.id, jane.id);
    const tBob = await linkFor(a, doc.id, bob.id);
    expect((await request(app).get('/api/public/sign/not-a-token')).status).toBe(404);
    const { expiresAt } = await theDoc();
    await db.update(signDocuments).set({ expiresAt: new Date(Date.now() - 1000) });
    const gone = await request(app).get(`/api/public/sign/${tJane}`);
    expect(gone.status).toBe(410);
    expect(gone.body.error).toBe('This signing link is no longer active.');
    expect((await request(app).post(`/api/public/sign/${tJane}`).send({ consent: true, values: {} })).status).toBe(410);
    expect((await request(app).get(`/api/public/sign/${tJane}/pdf`)).status).toBe(410);

    await db.update(signDocuments).set({ expiresAt });
    await finish(tJane);
    await finish(tBob);
    await db.update(signDocuments).set({ expiresAt: new Date(Date.now() - 1000) });
    const after = await request(app).get(`/api/public/sign/${tJane}`);
    expect(after.status).toBe(200);
    expect(after.body).toMatchObject({ status: 'Completed', recipient: { status: 'Signed' } });
    expect((await request(app).get(`/api/public/sign/${tJane}/pdf`)).status).toBe(200);
  });
});

describe('signing (SGN-020, SGN-023, SGN-025, SGN-028, SGN-029, SGN-042)', () => {
  it('checks every value, goes Sent → Viewed → Partially Signed → Completed, and stamps the final PDF', async () => {
    const jane = { id: rid(), name: 'Jane Smith', email: 'jane@example.com' };
    const bob = { id: rid(), name: 'Bob Jones', email: 'bob@example.com' };
    const { a, doc } = await setup({ recipients: [jane, bob] });
    const body = draft([jane, bob]);
    body.fields.push({ id: rid(), recipientId: jane.id, type: 'text', page: 1, x: 0.1, y: 0.5, width: 0.24, height: 0.032, required: true, label: 'Lot' });
    await a.put(`/api/sign/documents/${doc.id}`).send(body);
    await send(a, doc.id);
    const t = await linkFor(a, doc.id, jane.id);
    expect((await theDoc()).status).toBe('Sent');
    const view = (await request(app).get(`/api/public/sign/${t}`)).body;
    expect((await theDoc()).status).toBe('Viewed');
    const [seen] = await db.select().from(signRecipients).where(eq(signRecipients.id, jane.id));
    expect(seen).toMatchObject({ status: 'Viewed' });
    expect(seen!.viewedAt).toBeInstanceOf(Date);

    const ids = Object.fromEntries(view.fields.map((f: { type: string; id: string }) => [f.type, f.id])) as Record<string, string>;
    const good = { [ids.signature!]: PNG, [ids.checkbox!]: 'true', [ids.text!]: 'Lot 12', [ids.date!]: '1999-01-01', [ids.name!]: 'Someone Else' };
    const post = (values: Record<string, string>) => request(app).post(`/api/public/sign/${t}`).send({ consent: true, values, methods: { [ids.signature!]: 'typed' } });
    const tooWide = Buffer.alloc(40);
    Buffer.from('89504e470d0a1a0a', 'hex').copy(tooWide, 0);
    tooWide.writeUInt32BE(13, 8);
    tooWide.write('IHDR', 12);
    tooWide.writeUInt32BE(5000, 16);
    tooWide.writeUInt32BE(100, 20);
    expect((await post({ ...good, [ids.text!]: '' })).body.error).toBe('Complete every required field before finishing.');
    expect((await post({ ...good, [ids.checkbox!]: 'yes' })).body.error).toBe('Invalid checkbox value.');
    expect((await post({ ...good, [ids.text!]: 'x'.repeat(2001) })).body.error).toBe('Text field is too long.');
    expect((await post({ ...good, [ids.signature!]: 'data:image/jpeg;base64,/9j/4AAQ' })).body.error).toBe('Signatures must be PNG images.');
    expect((await post({ ...good, [ids.signature!]: `data:image/png;base64,${tooWide.toString('base64')}` })).body.error).toBe('Signature dimensions are too large.');
    expect((await db.select().from(signRecipients).where(eq(signRecipients.id, jane.id)))[0]!.status).toBe('Viewed'); // nothing kept

    expect((await post(good)).body).toEqual({ message: 'Your signature is recorded. The agreement is awaiting the remaining recipients.', completed: false });
    expect((await theDoc()).status).toBe('Partially Signed');
    expect((await auditRows('Signed'))[0]).toMatchObject({ actor: 'jane@example.com', detail: `Recipient ${jane.id}; attribution: private email link. Signature typed.` });
    const janeFields = await db.select().from(signFields).where(eq(signFields.recipientId, jane.id));
    const value = (type: string) => janeFields.find((f) => (f.data as { type: string }).type === type)!.value;
    expect(value('date')).toBe(new Date().toISOString().slice(0, 10)); // the signing date, not what the browser sent
    expect(value('name')).toBe('Jane Smith');

    await finish(await linkFor(a, doc.id, bob.id));
    const d = await theDoc();
    expect(d.status).toBe('Completed');
    const final = await PDFDocument.load(await stored(d.finalKey!), { updateMetadata: false });
    expect(final.getTitle()).toBe('Service agreement');
    expect(final.getProducer()).toBe('ProTech Sign');
    const text = await pdfText(await stored(d.finalKey!));
    for (const s of ['Lot 12', 'Jane Smith', 'Bob Jones', 'X']) expect(text.split('\n')).toContain(s);
    expect((await auditRows('Completed'))[0]).toMatchObject({ actor: 'System', detail: `Final PDF SHA-256: ${d.finalHash}` });
    expect((await jobs('invitation')).every((j) => j.status === 'Cancelled')).toBe(true); // nothing left to send
  });

  it('the completion certificate shows the hashes, the signers and every audit event', async () => {
    const { a, doc, recipients } = await setup();
    await send(a, doc.id);
    await finish(await linkFor(a, doc.id, recipients[0]!.id));
    const d = await theDoc();
    const [r] = await db.select().from(signRecipients);
    const text = await pdfText(await stored(d.certificateKey!));
    for (const line of [
      'ProTech Sign — Completion Certificate', `Document: ${d.title}`, `Identifier: ${d.id} | Version ${d.version}`,
      `Final PDF SHA-256: ${d.finalHash}`, `Original SHA-256: ${d.originalHash}`, `Prepared SHA-256: ${d.preparedHash}`,
      `Jane Smith <jane@example.com> | signed ${r!.signedAt!.toISOString()}`,
      'Attribution is based on email-link possession and, where enabled, an emailed code.',
      'This certificate does not independently verify identity or certify legal compliance.',
    ]) expect(text).toContain(line);
    const events = await db.select().from(signAudit).where(eq(signAudit.documentId, doc.id)).orderBy(signAudit.sequence);
    expect(events.map((e) => e.action)).toContain('Completed');
    for (const e of events) {
      expect(text).toContain(`${e.createdAt.toISOString()} | ${e.action} | ${e.actor}`);
      expect(text).toContain(`Event SHA-256: ${e.eventHash}`);
    }
  });

  it('accepts the emailed code, refuses it once expired, and records it in the attribution', async () => {
    const jane = { id: rid(), name: 'Jane Smith', email: 'jane@example.com', requireCode: true };
    const { a, doc } = await setup({ recipients: [jane] });
    await send(a, doc.id);
    const t = await linkFor(a, doc.id, jane.id);
    const askCode = async () => {
      expect((await request(app).post(`/api/public/sign/${t}/verification`).send({})).body.message).toBe('A verification code has been queued for your email.');
      const [r] = await db.select().from(signRecipients);
      for (const job of await jobs('verification')) {
        if (!job.payload) continue;
        const code = /\b(\d{6})\b/.exec(payload(job).text)?.[1];
        if (code && hash(`${jane.id}:${code}`) === r!.codeHash) return { code, message: payload(job) };
      }
      throw new Error('no matching code email');
    };
    const first = await askCode();
    expect(first.message.subject).toBe('Your ProTech Sign verification code');
    expect(first.message.text).toBe(`Your verification code is ${first.code}. It expires in 10 minutes. Do not share this code.`);
    expect(first.message.html).not.toContain('Review &amp; Sign');
    expect(await auditRows('Verification code issued')).toHaveLength(1);

    await db.update(signRecipients).set({ codeExpires: new Date(Date.now() - 1000) });
    expect((await finish(t, { code: first.code })).body.error).toBe('Request a new verification code.');
    const fresh = await askCode(); // allowed again once the old code has expired
    const done = await finish(t, { code: fresh.code });
    expect(done.body.completed).toBe(true);
    expect((await auditRows('Signed'))[0]!.detail).toContain('attribution: private email link and emailed one-time code.');
    expect((await db.select().from(signRecipients))[0]!.codeHash).toBeNull();
  });
});

describe('closing a document (SGN-026, SGN-030, SGN-037)', () => {
  it('a signer who signed cannot decline; declining records the reason and emails everyone and the notification address', async () => {
    await withNotify(async () => {
      const jane = { id: rid(), name: 'Jane Smith', email: 'jane@example.com' };
      const bob = { id: rid(), name: 'Bob Jones', email: 'bob@example.com' };
      const { a, doc } = await setup({ recipients: [jane, bob] });
      await send(a, doc.id);
      const tJane = await linkFor(a, doc.id, jane.id);
      const tBob = await linkFor(a, doc.id, bob.id);
      await finish(tJane);
      const signedDecline = await request(app).post(`/api/public/sign/${tJane}/decline`).send({});
      expect(signedDecline.status).toBe(409);
      expect(signedDecline.body.error).toBe('A signed agreement cannot be declined.');
      expect((await request(app).post(`/api/public/sign/${tBob}/decline`).send({ reason: 'x'.repeat(1001) })).status).toBe(400);
      expect((await request(app).post(`/api/public/sign/${tBob}/decline`).send({ reason: 'Wrong price' })).body.message).toBe('The agreement has been declined. The sender will be notified.');

      expect((await auditRows('Declined'))[0]).toMatchObject({ actor: 'bob@example.com', detail: 'Wrong price' });
      expect((await db.select().from(signRecipients)).every((r) => r.tokenHash === null && r.codeHash === null)).toBe(true);
      const declined = await jobs('declined');
      expect(declined.map((j) => j.recipient).sort()).toEqual(['bob@example.com', 'jane@example.com', NOTIFY]);
      expect(payload(declined[0]!)).toMatchObject({ subject: 'Service agreement — declined', text: 'Bob Jones declined the agreement.\nReason: Wrong price' });
      expect((await jobs('invitation')).some((j) => j.status === 'Queued')).toBe(false);
    });
  });

  it('voiding and completing email every recipient and the notification address', async () => {
    await withNotify(async () => {
      const { a, doc } = await setup();
      await send(a, doc.id);
      expect((await act(a, doc.id, { action: 'void' })).body.message).toBe('Document voided and signing access revoked.');
      expect((await auditRows('Voided'))[0]!.actor).toBe('pm@example.com');
      const voided = await jobs('voided');
      expect(voided.map((j) => j.recipient).sort()).toEqual(['jane@example.com', NOTIFY]);
      expect(payload(voided[0]!)).toMatchObject({ subject: 'Service agreement — voided', text: 'This agreement has been voided. Signing links are no longer active.' });
      expect(payload(voided[0]!).html).not.toContain('Review &amp; Sign');

      const copy = (await act(a, doc.id, { action: 'duplicate' })).body.documentId as string;
      await send(a, copy);
      const [r] = await db.select().from(signRecipients).where(eq(signRecipients.documentId, copy));
      await finish(await linkFor(a, copy, r!.id));
      const completed = await jobs('completed');
      expect(completed.map((j) => j.recipient).sort()).toEqual(['jane@example.com', NOTIFY]);
      expect(payload(completed[0]!).text).toBe('All recipients have signed. The completed agreement and audit certificate are attached.');
    });
  });
});

describe('audit, integrity and downloads (SGN-031..034)', () => {
  it('chains every event, records the address and at most 1000 characters of browser, and lists them newest first', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const a = await loggedIn('pm@example.com');
    await a.put('/api/sign/settings').send(SETTINGS);
    const bytes = await pdf();
    const u = (await a.post('/api/sign/uploads').send({ name: 'c.pdf', size: bytes.length, contentType: 'application/pdf' })).body;
    await a.put(u.url).set('Content-Type', 'application/octet-stream').send(bytes);
    const doc = (await a.post('/api/sign/documents').set('User-Agent', 'B'.repeat(1500)).set('X-Forwarded-For', '203.0.113.7').send({ uploadId: u.uploadId, title: 'T' })).body;
    const [uploaded] = await auditRows('Document uploaded');
    expect(uploaded!.userAgent).toHaveLength(1000);
    expect(uploaded!.ip).toBe('203.0.113.7');

    const jane = { id: rid(), name: 'Jane Smith', email: 'jane@example.com' };
    await a.put(`/api/sign/documents/${doc.id}`).send(draft([jane]));
    await send(a, doc.id);
    await linkFor(a, doc.id, jane.id);
    await a.get(`/api/sign/documents/${doc.id}/pdf`); // downloads are not audited
    const list = (await a.get(`/api/sign/documents/${doc.id}/audit`)).body as Array<{ action: string; actor: string }>;
    expect(list.map((e) => e.action)).toEqual(['Signing link issued', 'Sent', 'Signing link issued', 'Draft saved', 'Document uploaded']);

    const rows = await db.select().from(signAudit).orderBy(signAudit.sequence);
    rows.forEach((e, i) => expect(e.previousHash).toBe(i ? rows[i - 1]!.eventHash : ''));
    expect(await verifyChain(db, doc.id)).toBe(true);
    await db.update(signAudit).set({ detail: 'edited later' }).where(eq(signAudit.id, rows[2]!.id));
    expect(await verifyChain(db, doc.id)).toBe(false);
  });

  it('downloads are hash-checked: a changed signed PDF or certificate is refused', async () => {
    const { a, doc, recipients } = await setup();
    await send(a, doc.id);
    const t = await linkFor(a, doc.id, recipients[0]!.id);
    await finish(t);
    const d = await theDoc();
    const signedPdf = await binary(a.get(`/api/sign/documents/${doc.id}/pdf`));
    expect(signedPdf.status).toBe(200);
    expect(signedPdf.headers['content-type']).toMatch(/^application\/pdf/);
    expect(signedPdf.headers['content-disposition']).toBe('inline; filename="agreement.pdf"');
    expect(hash(signedPdf.body)).toBe(d.finalHash);
    expect(hash((await binary(a.get(`/api/sign/documents/${doc.id}/pdf?version=original`))).body)).toBe(d.originalHash);
    const cert = await binary(a.get(`/api/sign/documents/${doc.id}/certificate`));
    expect(cert.headers['content-disposition']).toBe('attachment; filename="completion-certificate.pdf"');
    expect(hash(cert.body)).toBe(d.certificateHash);

    await getStorage().delete(d.finalKey!);
    await getStorage().put(d.finalKey!, await pdf(), 'application/pdf');
    const changed = await a.get(`/api/sign/documents/${doc.id}/pdf`);
    expect(changed.status).toBe(409);
    expect(changed.body.error).toBe('Document integrity verification failed.');
    expect((await act(a, doc.id, { action: 'verify' })).body.error).toBe('Integrity verification failed.');
    expect((await request(app).get(`/api/public/sign/${t}/pdf`)).status).toBe(409);
    await getStorage().delete(d.certificateKey!);
    await getStorage().put(d.certificateKey!, await pdf(), 'application/pdf');
    expect((await a.get(`/api/sign/documents/${doc.id}/certificate`)).body.error).toBe('Certificate integrity verification failed.');

    const copy = (await act(a, doc.id, { action: 'duplicate' })).body.documentId as string;
    expect((await a.get(`/api/sign/documents/${copy}/certificate`)).status).toBe(404);
  });
});

describe('managing sent documents (SGN-035, SGN-038, SGN-039)', () => {
  it('manual reminders: only the current group, with new links, once a minute, never after expiry', async () => {
    const r1 = { id: rid(), name: 'One', email: 'one@example.com', order: 1 };
    const r2 = { id: rid(), name: 'Two', email: 'two@example.com', order: 2 };
    const { a, doc } = await setup({ recipients: [r1, r2], sequential: true });
    await send(a, doc.id);
    const tokens = async () => Object.fromEntries((await db.select().from(signRecipients)).map((r) => [r.email, r.tokenHash]));
    const before = await tokens();
    expect((await act(a, doc.id, { action: 'remind' })).body.message).toBe('Reminder queued. Previous signing links have been replaced.');
    const after = await tokens();
    expect(after['one@example.com']).not.toBe(before['one@example.com']);
    expect(after['two@example.com']).toBeNull();
    expect((await jobs('invitation')).map((j) => [j.recipient, j.status])).toEqual([['one@example.com', 'Cancelled'], ['one@example.com', 'Queued']]);
    expect((await auditRows('Reminder queued'))[0]!.actor).toBe('pm@example.com');
    expect((await theDoc()).lastReminderAt).toBeInstanceOf(Date);

    const soon = await act(a, doc.id, { action: 'remind' });
    expect(soon.status).toBe(429);
    expect(soon.body.error).toBe('Wait a minute before sending another reminder.');
    expect((await act(a, doc.id, { action: 'remind', recipientId: r2.id })).body.error).toBe('No eligible recipient selected.'); // not their turn yet
    await db.update(signDocuments).set({ lastReminderAt: new Date(Date.now() - 120_000) });
    expect((await act(a, doc.id, { action: 'remind', recipientId: r1.id })).status).toBe(200);
    await db.update(signDocuments).set({ lastReminderAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 1000) });
    const expired = await act(a, doc.id, { action: 'remind' });
    expect(expired.status).toBe(410);
    expect(expired.body.error).toBe('This document has expired.');
  });

  it('automatic reminders are off at 0 days and only remind the current group; expiry is audited and emails no one', async () => {
    const r1 = { id: rid(), name: 'One', email: 'one@example.com', order: 1 };
    const r2 = { id: rid(), name: 'Two', email: 'two@example.com', order: 2 };
    const { a, doc } = await setup({ recipients: [r1, r2], sequential: true });
    await a.put('/api/sign/settings').send({ ...SETTINGS, reminderDays: 0 });
    await send(a, doc.id);
    await db.update(signDocuments).set({ sentAt: new Date(Date.now() - 10 * 86_400_000) });
    expect(await runReminders(db)).toEqual({ expired: 0, reminded: 0 });
    await a.put('/api/sign/settings').send(SETTINGS);
    expect(await runReminders(db)).toEqual({ expired: 0, reminded: 1 });
    expect((await jobs('invitation')).map((j) => j.recipient)).toEqual(['one@example.com', 'one@example.com']);
    expect((await auditRows('Automatic reminder queued'))[0]!.actor).toBe('System');
    expect((await auditRows('Signing link issued')).at(-1)!.actor).toBe('System');

    const countBefore = (await jobs()).length;
    await db.update(signDocuments).set({ expiresAt: new Date(Date.now() - 1000) });
    expect(await runReminders(db)).toEqual({ expired: 1, reminded: 0 });
    expect((await auditRows('Expired'))[0]!.actor).toBe('System');
    expect(await jobs()).toHaveLength(countBefore); // no email on expiry
    expect((await jobs('invitation')).some((j) => j.status === 'Queued')).toBe(false);
  });
});

describe('templates and contacts (SGN-043..045)', () => {
  it('templates keep no names or emails, list newest first, start audited drafts, and delete without touching documents', async () => {
    const { a, doc } = await setup();
    const bare = (await upload(a, await pdf())).body;
    expect((await a.post('/api/sign/templates').send({ documentId: bare.id, name: 'Empty', category: '' })).body.error).toBe('Prepare fields before saving a template.');
    const first = (await a.post('/api/sign/templates').send({ documentId: doc.id, name: 'First', category: '' })).body;
    await a.post('/api/sign/templates').send({ documentId: doc.id, name: 'Second', category: 'Installs' });
    const [row] = await db.select().from(signTemplates).where(eq(signTemplates.id, first.id));
    expect(JSON.stringify(row!.data)).not.toMatch(/jane@example\.com|Jane Smith/);
    const list = (await a.get('/api/sign/templates')).body;
    expect(list.map((t: { name: string }) => t.name)).toEqual(['Second', 'First']);
    expect(list[0]).toMatchObject({ category: 'Installs', roleCount: 1, fieldCount: 4 });

    const used = (await a.post(`/api/sign/templates/${first.id}/use`).send({})).body;
    expect(used).toMatchObject({ title: 'First', status: 'Draft', pageCount: 2 });
    expect(used.fields).toHaveLength(4);
    expect((await db.select().from(signAudit).where(eq(signAudit.documentId, used.id))).map((e) => [e.action, e.detail])).toEqual([['Draft created from template', 'First']]);
    expect((await send(a, used.id)).body.error).toBe('Add a name and valid email for every recipient.'); // placeholders must be filled in first

    expect((await a.delete(`/api/sign/templates/${first.id}`)).status).toBe(204);
    expect((await a.get('/api/sign/templates')).body.map((t: { name: string }) => t.name)).toEqual(['Second']);
    expect((await a.get(`/api/sign/documents/${used.id}`)).status).toBe(200);
  });

  it('contacts: edit, delete, sorted by name; sending never overwrites an existing contact', async () => {
    const { a, doc } = await setup();
    await a.post('/api/sign/contacts').send({ name: 'Zed', email: 'zed@example.com', role: 'Other' });
    const jane = (await a.post('/api/sign/contacts').send({ name: 'J. Smith (kept)', email: 'jane@example.com', role: 'Client', company: 'Smith Co' })).body;
    expect((await a.post('/api/sign/contacts').send({ name: 'X', email: 'not-an-email', role: 'Client' })).status).toBe(400);
    await send(a, doc.id);
    expect((await a.get('/api/sign/contacts')).body.map((c: { name: string }) => c.name)).toEqual(['J. Smith (kept)', 'Zed']);
    const edited = (await a.post('/api/sign/contacts').send({ id: jane.id, name: 'Jane Smith', email: 'Jane@Smith.example', role: 'Client' })).body;
    expect(edited).toMatchObject({ id: jane.id, name: 'Jane Smith', email: 'jane@smith.example', company: '' });
    expect((await a.post('/api/sign/contacts').send({ id: randomUUID(), name: 'Nobody', email: 'n@example.com', role: 'Client' })).status).toBe(404);
    expect((await a.delete(`/api/sign/contacts/${jane.id}`)).status).toBe(204);
    expect((await db.select().from(signContacts)).map((c) => c.name)).toEqual(['Zed']);
    expect((await a.get(`/api/sign/documents/${doc.id}`)).body.recipients[0].email).toBe('jane@example.com'); // documents keep their recipients
  });
});

describe('settings (SGN-046, SGN-047)', () => {
  it('starts with the defaults, validates each setting, and applies a new expiry to later uploads', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const a = await loggedIn('pm@example.com');
    await withNotify(async () => {
      expect((await a.get('/api/sign/settings')).body).toMatchObject({
        businessName: 'ProTech Audio & Video', senderName: 'ProTech Audio & Video', senderEmail: '', reminderDays: 3, expirationDays: 30, logoUrl: '', brandColor: '#176b5b',
        emailReady: false, storageReady: true, adminEmail: NOTIFY,
      });
    });
    const put = (b: object) => a.put('/api/sign/settings').send({ ...SETTINGS, ...b });
    expect((await put({ businessName: '' })).status).toBe(400);
    expect((await put({ senderName: 'x'.repeat(151) })).status).toBe(400);
    expect((await put({ senderEmail: 'not an email' })).body.error).toBe('Enter a valid sender email.');
    expect((await put({ expirationDays: 0 })).status).toBe(400);
    expect((await put({ expirationDays: 366 })).status).toBe(400);
    expect((await put({ reminderDays: -1 })).status).toBe(400);
    expect((await put({ reminderDays: 0 })).status).toBe(200);
    expect((await put({ expirationDays: 45 })).body).toMatchObject({ emailReady: true, expirationDays: 45 });
    const doc = (await upload(a, await pdf())).body;
    expect(doc.expirationDays).toBe(45);

    await a.put(`/api/sign/documents/${doc.id}`).send(draft([{ id: rid(), name: 'Jane', email: 'jane@example.com' }]));
    await send(a, doc.id);
    expect((await put({ senderEmail: '' })).body.error).toBe('Keep a sender email configured while agreements are awaiting signatures.');
  });

  // Was a port bug (fixed): settings.tsx sends `logoUrl: undefined` / `brandColor: undefined` when those boxes are blank,
  // but PUT /api/sign/settings requires both strings, so "Save settings" fails until a logo is entered.
  it('saves settings the way the Settings page sends them when no logo is set', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const a = await loggedIn('pm@example.com');
    const { logoUrl: _blank, ...asTheFormSendsIt } = SETTINGS;
    expect((await a.put('/api/sign/settings').send(asTheFormSendsIt)).status).toBe(200);
  });
});

describe('email (SGN-050, SGN-051)', () => {
  it('builds the invitation with the logo, brand colour and sender, escaping the message', async () => {
    const { a, doc, recipients } = await setup();
    await a.put('/api/sign/settings').send({ ...SETTINGS, businessName: 'Lee & Sons <AV>', senderName: 'Pro<Tech>', logoUrl: 'https://cdn.example/logo.png', brandColor: '#112233' });
    await a.put(`/api/sign/documents/${doc.id}`).send(draft(recipients, { message: 'Hi <b>Jane</b>\nSee page 2' }));
    await send(a, doc.id);
    const inv = payload((await jobs('invitation'))[0]!);
    expect(inv).toMatchObject({ from: 'ProTech <sign@protech.example>', to: 'jane@example.com', subject: 'Signature requested: Service agreement' });
    expect(inv.text).toMatch(/^Hello Jane Smith,\nPlease review and sign Service agreement\.\n\nHi <b>Jane<\/b>\nSee page 2\nhttps:\/\/os\.example\.test\/sign\/[A-Za-z0-9_-]{43}$/);
    expect(inv.html).toContain('<img src="https://cdn.example/logo.png" alt="Lee &amp; Sons &lt;AV&gt;"');
    expect(inv.html).toContain('<h2>Lee &amp; Sons &lt;AV&gt;</h2>');
    expect(inv.html).toContain('Hello Jane Smith,<br>Please review and sign Service agreement.<br><br>Hi &lt;b&gt;Jane&lt;/b&gt;<br>See page 2');
    expect(inv.html).toContain('background:#112233');
    expect(inv.html).not.toContain('#176b5b');
    expect(inv.html).toMatch(/href="https:\/\/os\.example\.test\/sign\/[A-Za-z0-9_-]{43}">Review &amp; Sign<\/a>/);
    expect(inv.html).toContain('Sent securely with ProTech Sign. This private link is intended only for you. Do not forward it.');
  });

  it('lists email jobs without their contents, filtered by document on the server', async () => {
    const { a, doc } = await setup();
    await send(a, doc.id);
    const copy = (await act(a, doc.id, { action: 'duplicate' })).body.documentId as string;
    await send(a, copy);
    const all = (await a.get('/api/sign/email-events')).body as Array<Record<string, unknown>>;
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({ kind: 'invitation', recipient: 'jane@example.com', status: 'Queued', attempts: 0, lastError: null });
    expect(all[0]).not.toHaveProperty('payload');
    const mine = (await a.get(`/api/sign/email-events?documentId=${doc.id}`)).body as Array<{ documentId: string }>;
    expect(mine.map((e) => e.documentId)).toEqual([doc.id]);
  });
});

describe('records, lists and platform (SGN-052..057)', () => {
  it('counts the dashboard with the shown status, and lists 8 recent documents and 12 events', async () => {
    const { a, doc, recipients } = await setup();
    const copies: string[] = [];
    for (let i = 0; i < 9; i++) copies.push((await act(a, doc.id, { action: 'duplicate' })).body.documentId);
    const [awaiting, overdue, removed] = copies as [string, string, string];
    await send(a, doc.id);
    await finish(await linkFor(a, doc.id, recipients[0]!.id));
    await send(a, awaiting);
    await send(a, overdue);
    await db.update(signDocuments).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(signDocuments.id, overdue));
    await a.delete(`/api/sign/documents/${removed}`);

    const dash = (await a.get('/api/sign/dashboard')).body;
    expect(dash).toMatchObject({ total: 9, awaiting: 1, completed: 1, drafts: 6 });
    expect(dash.recentDocuments).toHaveLength(8);
    expect(dash.activity).toHaveLength(12);
    expect(dash.activity[0]).toMatchObject({ action: 'Draft deleted', documentId: removed });
    const docs = (await a.get('/api/sign/documents')).body as Array<{ id: string; status: string }>;
    expect(docs).toHaveLength(9);
    expect(docs.find((d) => d.id === overdue)!.status).toBe('Expired');
  });

  it("exports a ZIP with each document's files, metadata and audit, plus contacts, templates and email logs", async () => {
    const { a, doc, recipients } = await setup();
    await send(a, doc.id);
    await finish(await linkFor(a, doc.id, recipients[0]!.id));
    const res = await binary(a.get('/api/sign/export'));
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toBe('attachment; filename="protech-sign-backup.zip"');
    const files = unzip(res.body);
    expect([...files.keys()].sort()).toEqual([
      `${doc.id}/audit.json`, `${doc.id}/certificate.pdf`, `${doc.id}/metadata.json`, `${doc.id}/original.pdf`, `${doc.id}/prepared.pdf`, `${doc.id}/signed.pdf`,
      'contacts.json', 'email-attempts.json', 'email-events.json', 'templates.json',
    ].sort());
    const d = await theDoc();
    expect(hash(files.get(`${doc.id}/signed.pdf`)!)).toBe(d.finalHash);
    expect(JSON.parse(files.get(`${doc.id}/metadata.json`)!.toString())).toMatchObject({ id: doc.id, status: 'Completed', finalHash: d.finalHash });
    expect(JSON.parse(files.get(`${doc.id}/audit.json`)!.toString()).map((e: { action: string }) => e.action)).toContain('Completed');
    expect(JSON.parse(files.get('contacts.json')!.toString()).map((c: { email: string }) => c.email)).toEqual(['jane@example.com']);
  });

  // Was a port bug (fixed): server/sign/routes.ts (GET /export) writes audit.json from auditList(), which drops the
  // event and previous hashes, IP and browser that the Replit backup kept as evidence.
  it("the backup's audit.json keeps each event's hashes, IP and browser", async () => {
    const { a, doc } = await setup();
    const files = unzip((await binary(a.get('/api/sign/export'))).body);
    const rows = JSON.parse(files.get(`${doc.id}/audit.json`)!.toString());
    expect(rows[0]).toEqual(expect.objectContaining({ eventHash: expect.any(String), previousHash: expect.any(String), ip: expect.any(String), userAgent: expect.any(String) }));
  });

  it('limits signing requests to 120 a minute per address (changed: staff routes rely on the login instead)', async () => {
    const hit = (ip: string) => request(app).get(`/api/public/sign/${'a'.repeat(43)}`).set('X-Forwarded-For', ip);
    for (let i = 0; i < 120; i++) expect((await hit('198.51.100.9')).status).toBe(404);
    const limited = await hit('198.51.100.9');
    expect(limited.status).toBe(429);
    expect(limited.body.error).toMatch(/^Too many requests/);
    expect((await hit('198.51.100.10')).status).toBe(404); // another address is unaffected
  });

  it('sends no-store, no-referrer, noindex and nosniff headers, blocks cross-site staff posts and answers bad JSON plainly', async () => {
    const { a, doc } = await setup();
    for (const res of [await a.get('/api/sign/documents'), await request(app).get(`/api/public/sign/${'a'.repeat(43)}`)]) {
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-powered-by']).toBeUndefined();
    }
    const evil = await a.raw.post(`/api/sign/documents/${doc.id}/actions`).set('Origin', 'https://evil.example').set('Host', '127.0.0.1').send({ action: 'send' });
    expect(evil.status).toBe(403);
    expect((await theDoc()).status).toBe('Draft');
    const missing = await a.get(`/api/sign/documents/${randomUUID()}`);
    expect([missing.status, missing.body.error]).toEqual([404, 'Document not found']);
    const badJson = await a.post(`/api/sign/documents/${doc.id}/actions`).set('Content-Type', 'application/json').send('{"action":');
    expect([badJson.status, badJson.body.error]).toEqual([400, 'Invalid JSON.']);
  });

  // Was a port bug (fixed): contacts/templates routes parse :id with z.string().uuid().parse(), whose ZodError is not an
  // HttpError, so a malformed id is a 500 "Something went wrong." instead of a 400.
  it('answers a malformed contact or template id with 400', async () => {
    const { a } = await setup();
    expect((await a.delete('/api/sign/contacts/not-a-uuid')).status).toBe(400);
    expect((await a.post('/api/sign/templates/not-a-uuid/use').send({})).status).toBe(400);
  });

  it('answers the health check (changed: /api/health replaces /api/healthz)', async () => {
    const res = await request(app).get('/api/health');
    expect([res.status, res.body]).toEqual([200, { ok: true }]);
  });
});

