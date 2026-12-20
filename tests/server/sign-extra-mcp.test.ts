import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { auditLog, signAudit, signContacts, signDocuments, signEmailJobs, signFields, signRecipients, signTemplates } from '@shared/schema';
import { getStorage } from '../../server/platform/files';
import { hash, verifyChain } from '../../server/sign/core';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

it('checks and copies Sign documents privately, preserving permissions, idempotency and both audit logs', async () => {
  const admin = await createUser({ email: 'draft-admin@example.com', role: 'admin' });
  const tech = await createUser({ email: 'draft-tech@example.com', role: 'technician' });
  const session = await loggedIn(admin.email);
  const mint = async (userId: string, scope: string) => (await session.post('/api/admin/tokens')
    .send({ userId, scopes: [scope], name: 'Draft fixture' }).expect(201)).body.token as string;
  const reader = await mint(admin.id, 'sign:read');
  const writer = await mint(admin.id, 'sign:write');
  const denied = await mint(tech.id, 'sign:write');
  const call = (tool: string, args = {}, token = writer) => request(app).post('/api/agent/tools/sign_' + tool)
    .set('Authorization', 'Bearer ' + token).send(args);
  for (const tool of ['verify_document', 'duplicate_document', 'create_from_template']) {
    for (const token of [reader, denied]) await call(tool, {}, token).expect(403);
    await call(tool, { send: true }).expect(400);
  }
  await call('contact_summary', {}, denied).expect(403);
  const secret = 'private-fixture';
  const key = 'sign/agreements/' + randomUUID() + '.pdf';
  const bytes = Buffer.from(secret);
  await getStorage().put(key, bytes, 'application/pdf');
  const base = { originalKey: key, originalHash: hash(bytes), preparedKey: key, preparedHash: hash(bytes), pageCount: 1,
    sequential: false, message: secret, expirationDays: 30 };
  const [doc] = await db.insert(signDocuments).values({ ...base, title: secret }).returning();
  const documentId = doc!.id;
  const recipientId = randomUUID();
  const email = secret + '@example.com';
  await db.insert(signContacts).values({ name: secret, email });
  await db.insert(signRecipients).values({ id: recipientId, documentId, name: secret, email, tokenHash: secret, status: 'Signed' });
  const data = { id: randomUUID(), recipientId, type: 'signature', required: true };
  await db.insert(signFields).values({ id: data.id, documentId, recipientId, data, value: secret });
  const [template] = await db.insert(signTemplates).values({ name: secret, data: { ...base, fields: [data],
    recipients: [{ id: recipientId, role: 'Client', order: 1, requireCode: true }] } }).returning();
  const summary = await call('contact_summary', { documentId }, reader).expect(200);
  expect(summary.text).not.toContain(secret);
  expect(summary.body.result).toMatchObject({ clients: 1, coverage: { recipients: 1, saved: 1 } });
  const args = { documentId, requestId: randomUUID(), expectedVersion: 1 };
  await call('duplicate_document', { ...args, expectedVersion: 2 }).expect(409);
  await call('duplicate_document', { ...args, send: true }).expect(400);
  for (const [tool, input] of [['duplicate_document', args], ['create_from_template', { templateId: template!.id, requestId: randomUUID() }]] as const) {
    const results = await Promise.all([call(tool, input).expect(200), call(tool, input).expect(200)]);
    const id = results[0]!.body.result.documentId;
    expect(results[1]!.body.result.documentId).toBe(id);
    expect(results.map(r => r.body.result.reused).sort()).toEqual([false, true]);
    for (const r of results) expect(r.text).not.toContain(secret);
    const [recipient] = await db.select().from(signRecipients).where(eq(signRecipients.documentId, id));
    expect(recipient).toMatchObject({ status: 'Pending', tokenHash: null, codeHash: null });
    expect(recipient!.id).not.toBe(recipientId);
    if (tool === 'create_from_template') expect(recipient!.email).toMatch(/@invalid.local$/);
    else expect(recipient!.email).toBe(email);
    expect(await db.select().from(signFields).where(eq(signFields.documentId, id))).toMatchObject([{ recipientId: recipient!.id, value: null }]);
    expect(await db.select().from(signAudit).where(eq(signAudit.documentId, id))).toHaveLength(1);
    expect(await verifyChain(db, id)).toBe(true);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'tool.sign_' + tool))).toHaveLength(2);
    const verified = await call('verify_document', { documentId: id }).expect(200);
    expect(verified.text).not.toContain(secret);
    expect(verified.body.result.verified).toBe(true);
    await db.update(signAudit).set({ detail: 'modified' }).where(eq(signAudit.documentId, id));
    await call('verify_document', { documentId: id }).expect(409);
    await db.update(signDocuments).set({ deletedAt: new Date() }).where(eq(signDocuments.id, id));
    await call(tool, input).expect(409);
    await call('verify_document', { documentId: id }).expect(404);
  }
  expect(await db.select().from(signEmailJobs)).toHaveLength(0);
});

it('guards delivery by recipient list, draft version, both scopes and explicit consent with a simulated queue', async () => {
  const { setEmailSender } = await import('../../server/platform/email');
  const { resetEnvCache } = await import('../../server/env');
  const { vi } = await import('vitest');
  const { signSettings } = await import('@shared/schema');
  const user = await createUser({ email: 'fixture@example.com', role: 'admin' });
  const session = await loggedIn(user.email);
  const mint = async (scopes: string[]) => (await session.post('/api/admin/tokens').send({ name: 'Fixture', userId: user.id, scopes }).expect(201)).body.token;
  const writer = await mint(['sign:write','crm:write']);
  const narrow = await mint(['sign:write']);
  const email = 'fixture-recipient@example.invalid';
  const key = 'sign/agreements/' + randomUUID() + '.pdf';
  const bytes = Buffer.from('sample');
  await getStorage().put(key, bytes, 'application/pdf');
  const [doc] = await db.insert(signDocuments).values({ title: 'Sample', originalKey: key, originalHash: hash(bytes),
    preparedKey: key, preparedHash: hash(bytes), pageCount: 1, sequential: false, message: '', expirationDays: 30 }).returning();
  const id = randomUUID();
  await db.insert(signRecipients).values({ id, documentId: doc!.id, name: 'Fixture', email, role: 'Reviewer' });
  const fid = randomUUID();
  await db.insert(signFields).values({ id: fid, documentId: doc!.id, recipientId: id, data: { id: fid, recipientId: id, required: true, type: 'signature' } });
  await db.insert(signSettings).values({ id: 1, data: { senderEmail: 'fixture@example.invalid' } });
  const args = { documentId: doc!.id, expectedVersion: doc!.version, expectedRecipients: [email], confirmSend: true };
  const call = (patch: object, t = writer, action = 'send_document') => request(app).post('/api/agent/tools/sign_' + action)
    .set('Authorization', 'Bearer ' + t).send({ ...args, ...patch });
  try {
    vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 44).toString('base64'));
    vi.stubEnv('APP_URL', 'https://example.invalid');
    vi.stubEnv('VERCEL_ENV', undefined);
    resetEnvCache();
    setEmailSender({ send: async () => { throw Error('Unexpected send'); }, status: async () => ({ ok: false }) });
    await call({}, narrow).expect(403);
    await call({confirmSend: false}).expect(400);
    await call({expectedVersion: 99}).expect(409);
    await call({expectedRecipients: ['other@example.invalid']}).expect(409);
    await call({confirmSend: false}, writer, 'review_delivery').expect(200);
    expect(await db.select().from(signEmailJobs)).toHaveLength(0);
    const response = await call({}).expect(200);
    expect(response.text).not.toContain(email);
    await call({}).expect(409);
    expect(await db.select().from(signEmailJobs)).toHaveLength(1);
    const logs = await db.select().from(auditLog).where(eq(auditLog.action, 'tool.sign_send_document'));
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain(email);
  } finally {
    setEmailSender(undefined);
    vi.unstubAllEnvs();
    resetEnvCache();
  }
});
