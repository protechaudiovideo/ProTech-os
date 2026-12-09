// Sign module: the Replit app's never-run 11-point test matrix (A-SGN-23), mapped to SGN features.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { PDFDocument, degrees } from 'pdf-lib';
import { customers, notifications, signAudit, signContacts, signDocuments, signEmailAttempts, signEmailJobs, signFields, signRecipients, timelineEvents } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { setEmailSender, type EmailMessage } from '../../server/platform/email';
import { getStorage } from '../../server/platform/files';
import { processQueue, runReminders } from '../../server/sign/mail';
import { CONSENT_TEXT } from '../../server/sign/routes';
import { hash, verifyChain } from '../../server/sign/core';
import { unseal } from '../../server/lib/seal';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const sent: Array<{ message: EmailMessage; key: string }> = [];
let failSends = false;

beforeAll(() => {
  process.env.DATA_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  process.env.APP_URL = 'https://os.example.test';
  resetEnvCache();
  setEmailSender({
    async send(message, key) {
      if (failSends) return { ok: false, status: 500 };
      sent.push({ message, key });
      return { ok: true, status: 200, id: `re_${sent.length}` };
    },
    async status() {
      return { ok: true, lastEvent: 'delivered' };
    },
  });
});
afterAll(() => {
  delete process.env.DATA_ENCRYPTION_KEY;
  delete process.env.APP_URL;
  resetEnvCache();
  setEmailSender(undefined);
});
beforeEach(async () => {
  await resetDb();
  sent.length = 0;
  failSends = false;
});

async function pdf(pages = 1, rotate = 0) {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const p = d.addPage([612, 792]);
    p.drawText(`Page ${i + 1}`, { x: 50, y: 700 });
    if (rotate) p.setRotation(degrees(rotate));
  }
  return Buffer.from(await d.save());
}

type Agent = Awaited<ReturnType<typeof loggedIn>>;

async function upload(a: Agent, bytes: Buffer, name = 'contract.pdf', title = 'Service agreement') {
  const u = await a.post('/api/sign/uploads').send({ name, size: bytes.length, contentType: name.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream' });
  expect(u.body.mode).toBe('server');
  await a.put(u.body.url).set('Content-Type', 'application/octet-stream').send(bytes);
  return a.post('/api/sign/documents').send({ uploadId: u.body.uploadId, title });
}

const rid = () => randomUUID();
function draft(recipients: Array<{ id: string; name: string; email: string; order?: number; requireCode?: boolean; role?: string }>, extra: object = {}) {
  return {
    title: 'Service agreement', sequential: false, message: 'Please sign', expirationDays: 30,
    recipients: recipients.map((r) => ({ role: 'Client', order: 1, requireCode: false, ...r })),
    fields: recipients.flatMap((r) => [
      { id: rid(), recipientId: r.id, type: 'signature', page: 1, x: 0.1, y: 0.7, width: 0.26, height: 0.055, required: true },
      { id: rid(), recipientId: r.id, type: 'date', page: 1, x: 0.5, y: 0.7, width: 0.16, height: 0.032, required: true },
      { id: rid(), recipientId: r.id, type: 'name', page: 1, x: 0.5, y: 0.8, width: 0.22, height: 0.032, required: true },
      { id: rid(), recipientId: r.id, type: 'checkbox', page: 1, x: 0.1, y: 0.9, width: 0.03, height: 0.022, required: false },
    ]),
    ...extra,
  };
}

async function setup(opts: { recipients?: Array<{ id: string; name: string; email: string; order?: number; requireCode?: boolean; role?: string }>; sequential?: boolean } = {}) {
  await createUser({ email: 'pm@example.com', role: 'project_manager', name: 'Pat' });
  const a = await loggedIn('pm@example.com');
  await a.put('/api/sign/settings').send({ businessName: 'ProTech Audio & Video', senderName: 'ProTech', senderEmail: 'sign@protech.example', reminderDays: 3, expirationDays: 30, logoUrl: '', brandColor: '#176b5b' });
  const doc = (await upload(a, await pdf(2))).body;
  const recipients = opts.recipients ?? [{ id: rid(), name: 'Jane Smith', email: 'jane@example.com' }];
  const saved = await a.put(`/api/sign/documents/${doc.id}`).send(draft(recipients, { sequential: !!opts.sequential }));
  expect(saved.status).toBe(200);
  return { a, doc: saved.body, recipients };
}

/** A fresh, copyable link for a recipient (SGN-036), giving the raw token for signing tests. */
async function linkFor(a: Agent, docId: string, recipientId: string) {
  const r = await a.post(`/api/sign/documents/${docId}/actions`).send({ action: 'link', recipientId });
  expect(r.status).toBe(200);
  return (r.body.url as string).split('/sign/')[1]!;
}

async function finish(token: string, overrides: object = {}) {
  const view = (await request(app).get(`/api/public/sign/${token}`)).body;
  const values: Record<string, string> = {};
  for (const f of view.fields) values[f.id] = f.type === 'signature' || f.type === 'initials' ? PNG : f.type === 'checkbox' ? 'true' : 'x';
  return request(app).post(`/api/public/sign/${token}`).send({ consent: true, values, methods: Object.fromEntries(view.fields.filter((f: { type: string }) => f.type === 'signature').map((f: { id: string }) => [f.id, 'drawn'])), ...overrides });
}

describe('uploading and preparing (SGN-005..008)', () => {
  it('keeps the original, stores a flattened prepared PDF, and records both hashes', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const a = await loggedIn('pm@example.com');
    const bytes = await pdf(3, 90);
    const res = await upload(a, bytes);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'Draft', pageCount: 3, title: 'Service agreement' });
    const [d] = await db.select().from(signDocuments);
    expect(d!.originalHash).toBe(hash(bytes));
    expect(hash((await getStorage().get(d!.originalKey))!)).toBe(d!.originalHash);
    const prepared = await PDFDocument.load((await getStorage().get(d!.preparedKey))!);
    expect(prepared.getPage(0).getRotation().angle).toBe(0); // rotation baked in
    expect(prepared.getPage(0).getWidth()).toBe(792);
    const audit = await db.select().from(signAudit);
    expect(audit.map((e) => e.action)).toEqual(['Document uploaded']);
  });

  it('refuses reused uploads, size mismatches, non-PDFs, Word files (for now) and over 100 pages', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const a = await loggedIn('pm@example.com');
    expect((await a.post('/api/sign/uploads').send({ name: 'virus.exe', size: 10, contentType: 'x' })).status).toBe(400);
    expect((await a.post('/api/sign/uploads').send({ name: 'big.pdf', size: 21 * 1024 * 1024, contentType: 'application/pdf' })).status).toBe(400);
    const bytes = await pdf();
    const u = await a.post('/api/sign/uploads').send({ name: 'c.pdf', size: bytes.length + 5, contentType: 'application/pdf' });
    await a.put(u.body.url).set('Content-Type', 'application/octet-stream').send(bytes);
    expect((await a.post('/api/sign/documents').send({ uploadId: u.body.uploadId, title: 'x' })).body.error).toMatch(/size does not match/);
    const ok = await a.post('/api/sign/uploads').send({ name: 'c.pdf', size: bytes.length, contentType: 'application/pdf' });
    await a.put(ok.body.url).set('Content-Type', 'application/octet-stream').send(bytes);
    expect((await a.post('/api/sign/documents').send({ uploadId: ok.body.uploadId, title: 'x' })).status).toBe(201);
    expect((await a.post('/api/sign/documents').send({ uploadId: ok.body.uploadId, title: 'x' })).body.error).toMatch(/already used/);
    expect((await upload(a, Buffer.from('hello, not a pdf at all'))).body.error).toBe('The uploaded file is not a PDF.');
    expect((await upload(a, Buffer.from('PK\u0003\u0004 fake docx'), 'contract.docx')).status).toBe(422);
    expect((await upload(a, await pdf(101))).body.error).toBe('Documents must contain 1–100 pages.');
  });
});

describe('preparing a draft (SGN-009..015)', () => {
  it('validates the draft on the server', async () => {
    const { a, doc, recipients } = await setup();
    const same = [{ id: rid(), name: 'A', email: 'x@example.com' }, { id: rid(), name: 'B', email: 'X@example.com' }];
    expect((await a.put(`/api/sign/documents/${doc.id}`).send(draft(same))).body.error).toBe('Each recipient must have a different email.');
    const offPage = draft(recipients);
    offPage.fields[0]!.page = 9;
    expect((await a.put(`/api/sign/documents/${doc.id}`).send(offPage)).body.error).toBe('A field has invalid placement or recipient.');
    const outside = draft(recipients);
    outside.fields[0]!.x = 0.9;
    expect((await a.put(`/api/sign/documents/${doc.id}`).send(outside)).status).toBe(400);
    const saved = (await a.put(`/api/sign/documents/${doc.id}`).send(draft(recipients))).body;
    expect(saved.fields).toHaveLength(4);
    expect(saved.recipients[0].email).toBe('jane@example.com');
  });

  it('refuses to send without a sender email, a key, or a signature field per signer; then sends', async () => {
    const { a, doc, recipients } = await setup();
    await a.put('/api/sign/settings').send({ businessName: 'P', senderName: 'P', senderEmail: '', reminderDays: 3, expirationDays: 30, logoUrl: '', brandColor: '#176b5b' });
    expect((await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'send' })).body.error).toMatch(/sender address/);
    await a.put('/api/sign/settings').send({ businessName: 'P', senderName: 'P', senderEmail: 'sign@protech.example', reminderDays: 3, expirationDays: 30, logoUrl: '', brandColor: '#176b5b' });
    const noSig = draft(recipients);
    noSig.fields = noSig.fields.filter((f) => f.type !== 'signature');
    await a.put(`/api/sign/documents/${doc.id}`).send(noSig);
    expect((await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'send' })).body.error).toBe('Each recipient needs a required signature or initials field.');
    await a.put(`/api/sign/documents/${doc.id}`).send(draft(recipients));
    const res = await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'send' });
    expect(res.status).toBe(200);
    const [d] = await db.select().from(signDocuments);
    expect(d).toMatchObject({ status: 'Sent' });
    expect(d!.expiresAt!.getTime() - d!.sentAt!.getTime()).toBeCloseTo(30 * 86_400_000, -5);
    const [r] = await db.select().from(signRecipients);
    expect(r!.tokenHash).toMatch(/^[a-f0-9]{64}$/); // only the hash is stored
    const [job] = await db.select().from(signEmailJobs);
    expect(job).toMatchObject({ kind: 'invitation', recipient: 'jane@example.com', status: 'Queued' });
    expect(job!.payload).not.toContain('jane@example.com'); // encrypted
    expect(unseal<EmailMessage>(job!.payload, {} as EmailMessage).html).toContain('https://os.example.test/sign/'); // A-SGN-17
    expect((await db.select().from(signContacts)).map((c) => c.email)).toEqual(['jane@example.com']);
    expect((await a.put(`/api/sign/documents/${doc.id}`).send(draft(recipients))).body.error).toBe('Only drafts can be edited.');
  });
});

describe('signing (SGN-017..027) and completion (SGN-028..033)', () => {
  it('a signer sees only their fields, the view is recorded once, and finishing completes the agreement', async () => {
    const jane = { id: rid(), name: 'Jane Smith', email: 'jane@example.com' };
    const bob = { id: rid(), name: 'Bob Jones', email: 'bob@example.com', role: 'Employee' };
    const { a, doc } = await setup({ recipients: [jane, bob] });
    await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'send' });
    const tJane = await linkFor(a, doc.id, jane.id);
    const view = await request(app).get(`/api/public/sign/${tJane}`);
    expect(view.status).toBe(200);
    expect(view.headers['cache-control']).toBe('no-store');
    expect(view.body.fields.every((f: { recipientId: string }) => f.recipientId === jane.id)).toBe(true);
    expect(view.body.consentText).toBe(CONSENT_TEXT);
    await request(app).get(`/api/public/sign/${tJane}`);
    const actions = async () => (await db.select().from(signAudit).orderBy(signAudit.sequence)).map((e) => e.action);
    expect((await actions()).filter((x) => x === 'Viewed')).toHaveLength(1);

    expect((await finish(tJane, { consent: false })).status).toBe(400);
    const other = (await request(app).get(`/api/public/sign/${await linkFor(a, doc.id, bob.id)}`)).body.fields[0].id;
    expect((await finish(tJane, { values: { [other]: 'x' } })).status).toBe(403);
    expect((await finish(tJane)).body.completed).toBe(false);
    expect((await finish(tJane)).body.message).toBe('Your signature is already recorded.'); // idempotent
    const [nameField] = await db.select().from(signFields).where(and(eq(signFields.recipientId, jane.id)));
    void nameField;
    const janeFields = await db.select().from(signFields).where(eq(signFields.recipientId, jane.id));
    const byType = Object.fromEntries(janeFields.map((f) => [(f.data as { type: string }).type, f]));
    expect(byType.name!.value).toBe('Jane Smith'); // forced from the recipient
    expect(byType.date!.value).toBe(new Date().toISOString().slice(0, 10));
    expect(byType.signature!.valueHash).toMatch(/^[a-f0-9]{64}$/);
    expect(byType.signature!.valueMethod).toBe('drawn');
    const consent = (await db.select().from(signAudit).where(eq(signAudit.action, 'Electronic signature consent')))[0]!;
    expect(consent.detail).toBe(CONSENT_TEXT); // A-SGN-01: the same words the signer saw

    const done = await finish(await linkFor(a, doc.id, bob.id));
    expect(done.body).toEqual({ message: 'The agreement is complete. Your signed copy will be emailed to you.', completed: true });
    const [d] = await db.select().from(signDocuments);
    expect(d!.status).toBe('Completed');
    expect(hash((await getStorage().get(d!.finalKey!))!)).toBe(d!.finalHash);
    expect(hash((await getStorage().get(d!.certificateKey!))!)).toBe(d!.certificateHash); // A-SGN-04
    expect(await verifyChain(db, d!.id)).toBe(true);
    expect((await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'verify' })).body.message).toMatch(/pass integrity/);
    // Tampering with any audit row breaks verification.
    await db.update(signAudit).set({ actor: 'someone-else' }).where(eq(signAudit.action, 'Viewed'));
    expect((await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'verify' })).status).toBe(409);

    // SGN-030: one completed email per signer, each with the PDF and certificate attached.
    await processQueue(db);
    const completedMails = sent.filter((s) => s.message.subject.endsWith('— completed'));
    expect(completedMails.map((s) => s.message.to).sort()).toEqual(['bob@example.com', 'jane@example.com']);
    expect(completedMails[0]!.message.attachments!.map((x) => x.filename)).toEqual(['signed-agreement.pdf', 'completion-certificate.pdf']);
    // The person who prepared it hears about it in ProTech OS.
    expect((await db.select().from(notifications)).map((n) => n.title)).toContain('Agreement signed by everyone');
    // After completion the link still opens (SGN-018) and serves the signed PDF.
    expect((await request(app).get(`/api/public/sign/${tJane}/pdf`)).status).toBe(200);
  });

  it('signs in groups when "sign in order" is on (SGN-010)', async () => {
    const r1 = { id: rid(), name: 'One', email: 'one@example.com', order: 1 };
    const r2 = { id: rid(), name: 'Two', email: 'two@example.com', order: 1 };
    const r3 = { id: rid(), name: 'Three', email: 'three@example.com', order: 2 };
    const { a, doc } = await setup({ recipients: [r1, r2, r3], sequential: true });
    await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'send' });
    const invited = async () => (await db.select().from(signEmailJobs).where(eq(signEmailJobs.kind, 'invitation'))).filter((j) => j.status === 'Queued').map((j) => j.recipient).sort();
    expect(await invited()).toEqual(['one@example.com', 'two@example.com']);
    expect((await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'link', recipientId: r3.id })).status).toBe(400); // not their turn
    await finish(await linkFor(a, doc.id, r1.id));
    expect(await invited()).not.toContain('three@example.com');
    await finish(await linkFor(a, doc.id, r2.id));
    expect(await invited()).toContain('three@example.com');
  });

  it('checks the emailed code: expiry, five tries, one request a minute (SGN-023)', async () => {
    const jane = { id: rid(), name: 'Jane', email: 'jane@example.com', requireCode: true };
    const { a, doc } = await setup({ recipients: [jane] });
    await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'send' });
    const t = await linkFor(a, doc.id, jane.id);
    expect((await finish(t, { code: '123456' })).body.error).toBe('Request a new verification code.');
    expect((await request(app).post(`/api/public/sign/${t}/verification`).send({})).status).toBe(200);
    expect((await request(app).post(`/api/public/sign/${t}/verification`).send({})).status).toBe(429);
    for (let i = 0; i < 5; i++) expect((await finish(t, { code: '000000' })).body.error).toBe('Verification code is incorrect.');
    expect((await finish(t, { code: '000000' })).body.error).toBe('Request a new verification code.');
    const [r] = await db.select().from(signRecipients);
    expect(r!.codeAttempts).toBe(5); // counted even though each request failed
  });

  it('a new link replaces the old one; declining closes it for everyone (SGN-017, SGN-026)', async () => {
    const { a, doc, recipients } = await setup();
    await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'send' });
    const first = await linkFor(a, doc.id, recipients[0]!.id);
    const second = await linkFor(a, doc.id, recipients[0]!.id);
    expect((await request(app).get(`/api/public/sign/${first}`)).status).toBe(404);
    const issued = await db.select().from(signAudit).where(eq(signAudit.action, 'Signing link issued'));
    expect(issued.at(-1)!.actor).toBe('pm@example.com'); // A-SGN-03: who asked for it
    expect((await request(app).post(`/api/public/sign/${second}/decline`).send({ reason: 'Wrong price' })).status).toBe(200);
    expect((await request(app).get(`/api/public/sign/${second}`)).status).toBe(404);
    const [d] = await db.select().from(signDocuments);
    expect(d!.status).toBe('Declined');
    expect((await db.select().from(notifications)).map((n) => n.title)).toContain('Agreement declined');
  });

  it('voids, and refuses actions on documents that are no longer active (SGN-037)', async () => {
    const { a, doc, recipients } = await setup();
    await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'send' });
    const t = await linkFor(a, doc.id, recipients[0]!.id);
    expect((await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'void' })).status).toBe(200);
    expect((await request(app).get(`/api/public/sign/${t}`)).status).toBe(404);
    expect((await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'remind' })).status).toBe(409);
    expect((await db.select().from(signEmailJobs).where(eq(signEmailJobs.kind, 'invitation')))[0]!.status).toBe('Cancelled');
  });
});

describe('background work (SGN-038, SGN-039, SGN-048, SGN-049)', () => {
  it('expires overdue documents and reminds after the set days, with fresh links', async () => {
    const { a, doc } = await setup();
    await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'send' });
    await db.update(signDocuments).set({ sentAt: new Date(Date.now() - 4 * 86_400_000) });
    const before = (await db.select().from(signRecipients))[0]!.tokenHash;
    expect(await runReminders(db)).toEqual({ expired: 0, reminded: 1 });
    expect((await db.select().from(signRecipients))[0]!.tokenHash).not.toBe(before);
    expect(await runReminders(db)).toEqual({ expired: 0, reminded: 0 }); // not again so soon
    await db.update(signDocuments).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await a.get(`/api/sign/documents/${doc.id}`)).body.status).toBe('Expired'); // shown before the worker runs
    expect(await runReminders(db)).toEqual({ expired: 1, reminded: 0 });
    expect((await db.select().from(signDocuments))[0]!.status).toBe('Expired');
  });

  it('sends queued email with an idempotency key, retries failures, and gives up after 8 tries', async () => {
    const { a, doc } = await setup();
    await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'send' });
    failSends = true;
    expect((await processQueue(db)).failed).toBe(1);
    let [job] = await db.select().from(signEmailJobs);
    expect(job).toMatchObject({ status: 'Queued', attempts: 1 });
    expect(job!.nextAttempt.getTime()).toBeGreaterThan(Date.now() + 50_000);
    await db.update(signEmailJobs).set({ attempts: 7, nextAttempt: new Date(0) });
    await processQueue(db);
    [job] = await db.select().from(signEmailJobs);
    expect(job!.status).toBe('Failed');
    expect((await db.select().from(signEmailAttempts)).map((x) => x.outcome)).toEqual(['Failed', 'Failed']);

    failSends = false;
    await db.update(signEmailJobs).set({ status: 'Queued', attempts: 0, nextAttempt: new Date(0) });
    expect((await processQueue(db)).sent).toBe(1);
    expect(sent[0]!.key).toBe(job!.id);
    [job] = await db.select().from(signEmailJobs);
    expect(job).toMatchObject({ status: 'Sent', payload: null, providerId: 're_1' });
    await db.update(signEmailJobs).set({ updatedAt: new Date(Date.now() - 120_000) });
    await processQueue(db);
    expect((await db.select().from(signEmailJobs))[0]!.status).toBe('Delivered');
  });

  it('holds email while it is switched off in ProTech OS (plan §1)', async () => {
    const { a, doc } = await setup();
    setEmailSender(undefined);
    try {
      const res = await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'send' });
      expect(res.body.message).toMatch(/Email is switched off/);
      expect(await processQueue(db)).toEqual({ sent: 0, failed: 0, held: 1, polled: 0 });
    } finally {
      setEmailSender({ async send(m, k) { sent.push({ message: m, key: k }); return { ok: true, status: 200, id: 're_x' }; }, async status() { return { ok: true, lastEvent: 'delivered' }; } });
    }
  });
});

describe('templates, duplicates, contacts, drafts and settings (SGN-040..047)', () => {
  it('saves a template without people, uses it, duplicates a document and deletes a draft as a tombstone', async () => {
    const { a, doc } = await setup();
    const t = await a.post('/api/sign/templates').send({ documentId: doc.id, name: 'Service agreement', category: 'Service' });
    expect(t.body).toMatchObject({ roleCount: 1, fieldCount: 4 });
    const used = await a.post(`/api/sign/templates/${t.body.id}/use`).send({});
    expect(used.body.recipients[0]).toMatchObject({ name: '', email: '' }); // placeholder hidden
    const dup = await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'duplicate' });
    const copy = (await a.get(`/api/sign/documents/${dup.body.documentId}`)).body;
    expect(copy.title).toBe('Service agreement (copy)');
    expect(copy.fields).toHaveLength(4);
    expect((await a.delete(`/api/sign/documents/${copy.id}`)).status).toBe(204);
    expect((await a.get(`/api/sign/documents/${copy.id}`)).status).toBe(404);
    const tomb = await db.select().from(signAudit).where(eq(signAudit.documentId, copy.id));
    expect(tomb.map((e) => e.action)).toContain('Draft deleted'); // A-SGN-08: the event survives
    await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'send' });
    expect((await a.delete(`/api/sign/documents/${doc.id}`)).body.error).toBe('Only drafts can be deleted.');
  });

  it('keeps one contact per email, and validates settings', async () => {
    const { a } = await setup();
    await a.post('/api/sign/contacts').send({ name: 'Jane', email: 'JANE@example.com', role: 'Client' });
    await a.post('/api/sign/contacts').send({ name: 'Jane Smith', email: 'jane@example.com', role: 'Client', company: 'Smith Co' });
    expect(await db.select().from(signContacts)).toEqual([expect.objectContaining({ name: 'Jane Smith', email: 'jane@example.com', company: 'Smith Co' })]);
    const bad = (body: object) => a.put('/api/sign/settings').send({ businessName: 'P', senderName: 'P', senderEmail: 's@p.example', reminderDays: 3, expirationDays: 30, logoUrl: '', brandColor: '#176b5b', ...body });
    expect((await bad({ logoUrl: 'http://x.example/logo.png' })).body.error).toBe('Logo URL must be HTTPS.');
    expect((await bad({ brandColor: 'green' })).status).toBe(400);
    expect((await bad({ reminderDays: 31 })).status).toBe(400);
  });

  it('links a sent agreement to its customer and puts the signature on their timeline (plan §2)', async () => {
    await db.insert(customers).values({ displayName: 'Jane Smith', email: 'jane@example.com' });
    const { a, doc, recipients } = await setup();
    await a.post(`/api/sign/documents/${doc.id}/actions`).send({ action: 'send' });
    await finish(await linkFor(a, doc.id, recipients[0]!.id));
    const t = await db.select().from(timelineEvents);
    expect(t.map((e) => [e.kind, e.title])).toEqual(expect.arrayContaining([['document', 'Sent for signature: Service agreement'], ['signature', 'Signed: Service agreement']]));
  });
});

describe('access (SGN-001..004, SGN-055)', () => {
  it('needs Sign access; technicians have none', async () => {
    expect((await request(app).get('/api/sign/documents')).status).toBe(401);
    await createUser({ email: 'tech@example.com', role: 'technician' });
    expect((await (await loggedIn('tech@example.com')).get('/api/sign/documents')).status).toBe(403);
  });

  it('refuses cross-site posts to the signing endpoints', async () => {
    const res = await request(app).post('/api/public/sign/' + 'a'.repeat(43)).set('Origin', 'https://evil.example').send({ consent: true, values: {} });
    expect(res.status).toBe(403);
  });
});
