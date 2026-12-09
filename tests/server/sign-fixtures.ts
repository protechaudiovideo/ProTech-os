// Shared set-up for the Sign server tests (sign.test.ts, sign-more.test.ts): a fake email provider,
// sample PDFs, and helpers to upload, prepare, send and sign an agreement.
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import request from 'supertest';
import { randomBytes, randomUUID } from 'node:crypto';
import { PDFDocument, degrees } from 'pdf-lib';
import { resetEnvCache } from '../../server/env';
import { setEmailSender, type EmailMessage, type EmailSender } from '../../server/platform/email';
import { app, createUser, loggedIn, resetDb } from './helpers';

export const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** What the fake provider accepted; set `mail.fail` to make every send fail. Nothing leaves the test. */
export const sent: Array<{ message: EmailMessage; key: string }> = [];
export const mail = { fail: false };
export const fakeSender: EmailSender = {
  async send(message, key) {
    if (mail.fail) return { ok: false, status: 500 };
    sent.push({ message, key });
    return { ok: true, status: 200, id: `re_${sent.length}` };
  },
  async status() {
    return { ok: true, lastEvent: 'delivered' };
  },
};

/** Registers the hooks every Sign test file needs: an encryption key, APP_URL, the fake provider and a clean database. */
export function useSignTestEnv() {
  beforeAll(() => {
    process.env.DATA_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    process.env.APP_URL = 'https://os.example.test';
    resetEnvCache();
    setEmailSender(fakeSender);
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
    mail.fail = false;
    setEmailSender(fakeSender);
  });
}

export async function pdf(pages = 1, rotate = 0) {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const p = d.addPage([612, 792]);
    p.drawText(`Page ${i + 1}`, { x: 50, y: 700 });
    if (rotate) p.setRotation(degrees(rotate));
  }
  return Buffer.from(await d.save());
}

export type Agent = Awaited<ReturnType<typeof loggedIn>>;

export async function upload(a: Agent, bytes: Buffer, name = 'contract.pdf', title = 'Service agreement') {
  const u = await a.post('/api/sign/uploads').send({ name, size: bytes.length, contentType: name.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream' });
  expect(u.body.mode).toBe('server');
  await a.put(u.body.url).set('Content-Type', 'application/octet-stream').send(bytes);
  return a.post('/api/sign/documents').send({ uploadId: u.body.uploadId, title });
}

export const rid = () => randomUUID();
export type Person = { id: string; name: string; email: string; order?: number; requireCode?: boolean; role?: string };

export function draft(recipients: Person[], extra: object = {}) {
  return {
    title: 'Service agreement', sequential: false, message: 'Please sign', expirationDays: 30,
    recipients: recipients.map((r) => ({ role: 'Client', order: 1, requireCode: false, ...r })),
    fields: recipients.flatMap((r) => [
      { id: rid(), recipientId: r.id, type: 'signature', page: 1, x: 0.1, y: 0.7, width: 0.26, height: 0.055, required: true },
      { id: rid(), recipientId: r.id, type: 'date', page: 1, x: 0.5, y: 0.7, width: 0.16, height: 0.032, required: true },
      { id: rid(), recipientId: r.id, type: 'name', page: 1, x: 0.5, y: 0.8, width: 0.22, height: 0.032, required: true },
      { id: rid(), recipientId: r.id, type: 'checkbox', page: 1, x: 0.1, y: 0.9, width: 0.03, height: 0.022, required: false },
    ] as Array<{ id: string; recipientId: string; type: string; page: number; x: number; y: number; width: number; height: number; required: boolean; label?: string }>),
    ...extra,
  };
}

export const SETTINGS = { businessName: 'ProTech Audio & Video', senderName: 'ProTech', senderEmail: 'sign@protech.example', reminderDays: 3, expirationDays: 30, logoUrl: '', brandColor: '#176b5b' };

export async function setup(opts: { recipients?: Person[]; sequential?: boolean } = {}) {
  await createUser({ email: 'pm@example.com', role: 'project_manager', name: 'Pat' });
  const a = await loggedIn('pm@example.com');
  await a.put('/api/sign/settings').send(SETTINGS);
  const doc = (await upload(a, await pdf(2))).body;
  const recipients = opts.recipients ?? [{ id: rid(), name: 'Jane Smith', email: 'jane@example.com' }];
  const saved = await a.put(`/api/sign/documents/${doc.id}`).send(draft(recipients, { sequential: !!opts.sequential }));
  expect(saved.status).toBe(200);
  return { a, doc: saved.body, recipients };
}

/** A fresh, copyable link for a recipient (SGN-036), giving the raw token for signing tests. */
export async function linkFor(a: Agent, docId: string, recipientId: string) {
  const r = await a.post(`/api/sign/documents/${docId}/actions`).send({ action: 'link', recipientId });
  expect(r.status).toBe(200);
  return (r.body.url as string).split('/sign/')[1]!;
}

/** Fills every field the signer owns and finishes, as the signing page does. */
export async function finish(token: string, overrides: object = {}) {
  const view = (await request(app).get(`/api/public/sign/${token}`)).body;
  const values: Record<string, string> = {};
  for (const f of view.fields) values[f.id] = f.type === 'signature' || f.type === 'initials' ? PNG : f.type === 'checkbox' ? 'true' : 'x';
  return request(app).post(`/api/public/sign/${token}`).send({ consent: true, values, methods: Object.fromEntries(view.fields.filter((f: { type: string }) => f.type === 'signature').map((f: { id: string }) => [f.id, 'drawn'])), ...overrides });
}
