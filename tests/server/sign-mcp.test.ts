import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { signAudit, signDocuments, signEmailJobs, signFields, signRecipients, signTemplates } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

it('limits discovery to Sign access and returns only safe metadata across both agent transports', async () => {
  const admin = await createUser({ email: 'sign-admin@example.com', role: 'admin' });
  const tech = await createUser({ email: 'sign-tech@example.com', role: 'technician' });
  const session = await loggedIn(admin.email);
  const mint = async (userId: string, scope: string) => (await session.post('/api/admin/tokens')
    .send({ userId, scopes: [scope], name: 'Sign fixture' }).expect(201)).body.token as string;
  const reader = await mint(admin.id, 'sign:read');
  const denied = await mint(tech.id, 'sign:write');
  const wrong = await mint(admin.id, 'photos:read');
  const rpc = async (t: string, method: string, params = {}) => (await request(app).post('/mcp')
    .set('Authorization', 'Bearer ' + t).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
  const names = async (t: string) => (await rpc(t, 'tools/list')).tools.map((item: { name: string }) => item.name);
  expect(await names(reader)).toEqual(expect.arrayContaining([
    'sign_dashboard', 'sign_list_documents', 'sign_get_document', 'sign_document_history', 'sign_email_events', 'sign_list_templates',
  ]));
  for (const t of [denied, wrong]) {
    expect(await names(t)).not.toContain('sign_get_document');
    await request(app).post('/api/agent/tools/sign_dashboard').set('Authorization', 'Bearer ' + t).send({}).expect(403);
  }

  // No actual emails, signatures, uploads, PDF generation or signing links.
  const secret = 'do-not-return';
  const base = { originalKey: secret, originalHash: secret, preparedKey: secret, preparedHash: secret, pageCount: 2, message: secret };
  const [doc, deleted] = await db.insert(signDocuments).values([
    { ...base, title: 'Agreement 5%', status: 'Sent', expiresAt: new Date(0) },
    { ...base, title: 'Deleted agreement', deletedAt: new Date() },
    { ...base, title: 'Agreement 50' },
    { ...base, title: 'https://example.test/sign/' + secret },
  ]).returning();
  const documentId = doc!.id;
  const recipientId = randomUUID();
  await db.insert(signRecipients).values({ id: recipientId, documentId, name: secret, email: secret + '@example.com', tokenHash: secret, status: 'Signed' });
  await db.insert(signFields).values({ id: randomUUID(), recipientId, documentId, data: { label: secret }, value: secret });
  const event = { documentId, documentTitle: secret, actor: secret, detail: secret, version: 1, createdAt: new Date(), previousHash: secret, eventHash: secret };
  await db.insert(signAudit).values([{ ...event, id: randomUUID(), action: 'Sent' }, { ...event, id: randomUUID(), action: secret }]);
  await db.insert(signEmailJobs).values({ documentId, kind: 'invitation', recipient: secret, payload: secret, status: 'Failed', lastError: secret });
  await db.insert(signTemplates).values({ name: 'Service', category: 'Sales', data: { recipients: [secret], fields: [secret], storageKey: secret } });

  const call = (name: string, input = {}) => request(app).post('/api/agent/tools/' + name)
    .set('Authorization', 'Bearer ' + reader).send(input);
  const safe = async (name: string, input = {}) => {
    const response = await call(name, input).expect(200);
    expect(response.text).not.toContain(secret);
    return response.body.result;
  };
  expect(await safe('sign_dashboard')).toMatchObject({ total: 3, expired: 1, awaiting: 0, drafts: 2 });
  expect((await safe('sign_list_documents')).items).toHaveLength(3);
  expect((await safe('sign_list_documents', { q: '5%' })).items).toHaveLength(1);
  expect((await safe('sign_list_documents', { status: 'Expired' })).items).toMatchObject([{ id: documentId }]);
  expect((await safe('sign_list_documents', { status: 'Sent' })).items).toHaveLength(0);
  const read = await rpc(reader, 'tools/call', { name: 'sign_get_document', arguments: { documentId } });
  expect(read.content[0].text).not.toContain(secret);
  expect(JSON.parse(read.content[0].text)).toMatchObject({ id: documentId, recipientCount: 1, signedCount: 1, status: 'Expired' });
  expect(await safe('sign_document_history', { documentId, limit: 1 })).toMatchObject({ items: [{ action: 'Other' }], nextOffset: 1 });
  expect(await safe('sign_document_history', { documentId, offset: 1 })).toMatchObject({ items: [{ action: 'Sent' }], nextOffset: null });
  expect(await safe('sign_email_events', { documentId })).toMatchObject({ items: [{ kind: 'invitation', status: 'Failed' }] });
  expect(await safe('sign_list_templates')).toMatchObject({ items: [{ name: 'Service', roleCount: 1, fieldCount: 1 }] });
  for (const name of ['sign_get_document', 'sign_document_history', 'sign_email_events']) {
    await call(name, { documentId: deleted!.id }).expect(404);
    await call(name, { documentId, includeRecipient: true }).expect(400);
  }
});
