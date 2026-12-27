import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { changeOrders, clientDocuments, clientPortals, customers, projects, signDocuments } from '@shared/schema';
import { loadPrincipal } from '../../server/access/permissions';
import { linkedForCustomer, linkedForJob, loadLinked } from '../../server/drive/linked';
import { signedPdf } from '../../server/proposals/portal/portal';
import { hash } from '../../server/sign/core';
import { storeFile } from '../../server/sign/files';
import { getJobSummary } from '../../server/spine/summary';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

async function fixture() {
  const [owner, other] = await db.insert(customers).values([{ displayName: 'Household' }, { displayName: 'Other' }]).returning();
  const customerId = owner!.id;
  const [first, second] = await db.insert(projects).values([{ name: 'Theater', customerId }, { name: 'Kitchen', customerId }]).returning();
  const [portal] = await db.insert(clientPortals).values({ customerId, jobId: first!.id, tokenHash: 'fixture', tokenSealed: 'fixture' }).returning();
  return { customerId, otherId: other!.id, job: first!.id, sibling: second!.id, portal: portal! };
}

async function envelope(customerId: string, title: string, status = 'Sent') {
  const contents = Buffer.from('%PDF-1.7 ' + title);
  const final = status === 'Completed' ? { finalKey: await storeFile(contents), finalHash: hash(contents), completedAt: new Date() } : {};
  const [doc] = await db.insert(signDocuments).values({ customerId, title, status, originalKey: 'fixture', originalHash: 'h',
    preparedKey: 'fixture', preparedHash: 'h', pageCount: 1, ...final }).returning();
  return doc!.id;
}

async function change(jobId: string, customerId: string, signDocumentId: string, seq = 1) {
  const [co] = await db.insert(changeOrders).values({ jobId, seq, status: 'sent' }).returning();
  const [link] = await db.insert(clientDocuments).values({ kind: 'change_order', jobId, customerId, refId: co!.id,
    changeOrderId: co!.id, title: 'Change order', signDocumentId }).returning();
  return link!;
}

const count = async (jobId: string) => (await getJobSummary(db, jobId))!.counts.signDocuments;

it('shows only the selected job’s Sign history while keeping customer documents and enforcing Sign scope', async () => {
  const { job, sibling, customerId } = await fixture();
  const sent = await envelope(customerId, 'Theater');
  const signed = await envelope(customerId, 'Kitchen', 'Completed');
  const draft = await envelope(customerId, 'Draft', 'Draft');
  const agreement = await envelope(customerId, 'Customer agreement', 'Completed');
  await change(job, customerId, sent);
  await change(sibling, customerId, signed);
  await change(job, customerId, draft, 2);
  const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
  const tech = await createUser({ email: 'field@example.com', role: 'technician' });
  const office = await loggedIn(admin.email);
  const principal = (await loadPrincipal(db, admin.id))!;
  const path = '/api/jobs/' + job;
  expect((await office.get(path + '/summary').expect(200)).body.counts.signDocuments).toBe(1);
  expect((await office.get(path + '/documents').expect(200)).body.sign).toEqual([expect.objectContaining({ id: sent, status: 'Sent' })]);
  expect((await office.get('/api/jobs/' + sibling + '/documents').expect(200)).body.sign).toEqual([expect.objectContaining({ id: signed })]);
  const history = (await office.get('/api/crm/customers/' + customerId + '/documents').expect(200)).body.sign;
  expect(history.map((r: { id: string }) => r.id).sort()).toEqual([sent, signed, draft, agreement].sort());
  expect((await linkedForJob(db, principal, job)).map(d => d.id)).toEqual(['sign:' + sent]);
  expect((await linkedForCustomer(db, principal, customerId)).map(d => d.id).sort()).toEqual([draft, agreement].map(id => 'sign:' + id).sort());
  expect((await loadLinked(db, principal, 'sign', signed))?.jobIds).toEqual([sibling]);

  for (const [actor, scopes, visible] of [
    [admin, ['crm:read'], false], [tech, ['crm:read', 'sign:read'], false], [admin, ['crm:read', 'sign:read'], true],
  ] as const) {
    const { body } = await office.post('/api/admin/tokens').send({ userId: actor.id, scopes, name: 'Job test' }).expect(201);
    const auth = 'Bearer ' + body.token;
    const tab = await request(app).get(path + '/documents').set('Authorization', auth).expect(200);
    expect(tab.body.sign).toEqual(visible ? [expect.objectContaining({ id: sent })] : null);
    const summary = await request(app).get(path + '/summary').set('Authorization', auth).expect(200);
    expect(summary.body.counts.signDocuments).toBe(visible ? 1 : null);
    const result = await request(app).post('/mcp').set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'crm_get_job_summary', arguments: { jobId: job } } }).expect(200);
    expect(JSON.parse(result.body.result.content[0].text).counts.signDocuments).toBe(visible ? 1 : null);
  }
});

it('requires the original change order, signed customer, job and a unique assignment for a portal PDF', async () => {
  const { job, sibling, customerId, otherId, portal } = await fixture();
  const id = await envelope(customerId, 'Theater', 'Completed');
  const link = await change(job, customerId, id);
  const denied = async () => expect(signedPdf(db, portal, id)).rejects.toMatchObject({ status: 404 });
  await denied();
  await db.update(clientDocuments).set({ acceptedAt: new Date(), signedAt: new Date() });
  expect((await signedPdf(db, portal, id)).bytes.toString()).toContain('Theater');
  await db.update(signDocuments).set({ customerId: otherId });
  expect(await count(job)).toBe(0);
  await denied();
  await db.update(signDocuments).set({ customerId });
  await db.update(clientDocuments).set({ jobId: sibling });
  expect(await count(sibling)).toBe(0);
  await denied();
  await db.update(clientDocuments).set({ jobId: job });
  await change(sibling, customerId, id);
  expect([await count(job), await count(sibling)]).toEqual([0, 0]);
  await denied();
  await db.update(clientDocuments).set({ signDocumentId: null }).where(eq(clientDocuments.jobId, sibling));
  await db.update(clientDocuments).set({ refId: 'other' }).where(eq(clientDocuments.id, link.id));
  await denied();
  await db.update(clientDocuments).set({ refId: link.refId }).where(eq(clientDocuments.id, link.id));
  for (const status of ['Draft', 'Voided']) {
    await db.update(signDocuments).set({ status });
    expect(await count(job)).toBe(0);
    await denied();
  }
  await db.update(signDocuments).set({ status: 'Completed', deletedAt: new Date() });
  expect(await count(job)).toBe(0);
  await denied();
});

it('traces an exact publication and legacy e-signature handoff without promoting drafts, stale requests or offline approvals', async () => {
  const { job, sibling, customerId, otherId, portal } = await fixture();
  const id = await envelope(customerId, 'Published', 'Completed');
  await db.execute(sql`insert into proposals.tenants(id,name,company,created_at,updated_at) values ('protech','Test','{}','a','a')`);
  await db.execute(sql`insert into proposals.clients(id,tenant_id,name,customer_id,rev,created_at,updated_at)
    values ('c','protech','Client',${customerId},1,'a','a')`);
  await db.execute(sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,core_project_id,rev,created_at,updated_at)
    values ('o','protech','c','Opportunity','proposal',${job},1,'a','a')`);
  await db.execute(sql`insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
    values ('q','protech','o','Q-1',1,'open','2030-01-01','{}',1,'a','a')`);
  await db.execute(sql`insert into proposals.publications(id,tenant_id,quote_id,quote_number,quote_version,fingerprint,document,created_at,shared_at)
    values ('pub','protech','q','Q-1',1,'f','{}','a','a')`);
  await db.execute(sql`insert into proposals.signature_requests(id,tenant_id,publication_id,quote_id,customer_id,sign_document_id,signer_name,created_at)
    values ('r','protech','pub','q',${customerId},${id},'Client','a')`);
  await db.insert(clientDocuments).values({ kind: 'proposal', refId: 'q', jobId: job, customerId, title: 'Proposal' });
  expect(await count(job)).toBe(0);
  await db.execute(sql`update proposals.quotes set status='presented'`);
  expect([await count(job), await count(sibling)]).toEqual([1, 0]);
  await db.execute(sql`update proposals.signature_requests set status='stale'`);
  expect(await count(job)).toBe(0);
  await db.execute(sql`update proposals.quotes set status='accepted', accepted_publication_id='pub'`);
  await db.execute(sql`update proposals.signature_requests set status='accepted'`);
  await db.update(clientDocuments).set({ acceptedAt: new Date(), signedAt: new Date() });
  expect((await signedPdf(db, portal, id)).bytes.toString()).toContain('Published');
  await db.execute(sql`update proposals.signature_requests set customer_id=${otherId}`);
  await expect(signedPdf(db, portal, id)).rejects.toMatchObject({ status: 404 });
  await db.execute(sql`update proposals.signature_requests set customer_id=${customerId}`);
  await db.execute(sql`update proposals.opportunities set core_project_id=${sibling}`);
  await expect(signedPdf(db, portal, id)).rejects.toMatchObject({ status: 404 });
  expect([await count(job), await count(sibling)]).toEqual([0, 0]);
  await db.execute(sql`update proposals.opportunities set core_project_id=${job}`);
  await db.delete(clientDocuments);
  expect(await count(job)).toBe(0);
  await db.execute(sql`insert into proposals.projects(id,tenant_id,number,name,client_id,opportunity_id,quote_id,status,accepted,bom,
    contract_cents,base_contract_cents,payment_schedule,contract_quote,rev,created_at,updated_at,core_project_id)
    values ('p','protech','P','Project','c','o','q','planning','{}','[]',0,0,'[]','{}',1,'a','a',${job})`);
  await db.execute(sql`insert into proposals.job_handoffs(project_id,tenant_id,quote_id,core_project_id,method,created_at)
    values ('p','protech','q',${job},'offline_acceptance','a')`);
  expect(await count(job)).toBe(0);
  await db.execute(sql`update proposals.job_handoffs set method='e_signature'`);
  expect(await count(job)).toBe(1);
  await expect(signedPdf(db, portal, id)).rejects.toMatchObject({ status: 404 });
});
