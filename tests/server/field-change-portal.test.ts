import { randomBytes, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { clientDocuments, clientPortalPayments, customers, invoices, payments, products, projects, properties, signAudit, signDocuments } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { setPayGateway, stripeState } from '../../server/money/stripe';
import { createFakeStripe, type FakeStripe } from '../../server/money/stripe-fake';
import { setProposalsContext } from '../../server/proposals';
import { fileBytes } from '../../server/sign/files';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { PNG } from './sign-fixtures';

beforeAll(() => {
  process.env.DATA_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  process.env.APP_URL = 'https://os.example.test';
  resetEnvCache();
});
afterAll(() => {
  delete process.env.DATA_ENCRYPTION_KEY;
  delete process.env.APP_URL;
  resetEnvCache();
});

afterEach(() => setPayGateway(null));

async function expectNoPayment(gateway: FakeStripe) {
  expect(gateway.calls).toEqual([]);
  expect(gateway.intents.size).toBe(0);
  expect(await db.select({id: payments.id}).from(payments)).toEqual([]);
  expect(await db.select({id: clientPortalPayments.paymentId}).from(clientPortalPayments)).toEqual([]);
  expect((await db.execute(sql`select 1 from core.service_billing_work where attempted_at is not null
    union all select 1 from core.service_ledger where intent_ref is not null or charge_ref is not null`)).rows).toEqual([]);
}

async function sign(signToken: string, duplicate = false) {
  const path = '/api/public/sign/' + signToken;
  const { body: view } = await request(app).get(path).expect(200);
  const values: Record<string, string> = {}, methods: Record<string, string> = {};
  for (const f of view.fields) {
    values[f.id] = f.type === 'signature' ? PNG : 'x';
    if (f.type === 'signature') methods[f.id] = 'typed';
  }
  const submit = () => request(app).post(path).send({ consent: true, values, methods }).expect(200);
  const results = await Promise.all(duplicate ? [submit(), submit()] : [submit()]);
  for (const result of results) expect(result.body.completed).toBe(true);
  if (duplicate) expect(results.filter(r => r.body.message === 'Your signature is already recorded.')).toHaveLength(1);
}

async function pdfText(key: string) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(await fileBytes(key)), disableFontFace: true, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const { items } = await (await pdf.getPage(n)).getTextContent();
      pages.push(items.map(i => 'str' in i ? i.str : '').join(' '));
    }
    return pages.join(' ').replace(/\s+/g, ' ');
  } finally {
    await task.destroy();
  }
}

it('holds a discounted field change until signed, then applies the agreed scope and invoices once without starting payment', async () => {
  await resetDb();
  setProposalsContext(undefined);
  const gateway = createFakeStripe();
  setPayGateway(gateway);
  expect((await stripeState(db)).fake).toBe(true);
  await createUser({ email: 'pm@example.com', role: 'project_manager', name: 'Mike' });
  const pm = await loggedIn('pm@example.com');
  const [client] = await db.insert(customers).values({ displayName: 'Taylor Reed', email: 'taylor@example.com' }).returning();
  const customerId = client!.id;
  await db.insert(properties).values({ customerId, address1: '10 Main St', city: 'Philadelphia', state: 'PA', postalCode: '19103' });
  const { body: { quoteId } } = await pm.post('/api/proposals/os/proposals').send({ customerId, name: 'Theater', crew: 'with_alman', paymentTermsKey: 'standard' }).expect(201);
  const revision = (await pm.get('/api/proposals/workspace')).body.revision;
  const lines = [{ id: 'ln_tv', kind: 'equipment', name: 'TV', priceCents: 200000, costCents: 100000, laborHours: 2, quantity: 1, location: 'Theater', system: 'Video', taxable: true }];
  await pm.post('/api/proposals/workspace').send({ command: { type: 'quote.save', quoteId, patch: { lines } }, revision }).expect(200);
  await pm.post(`/api/proposals/os/quotes/${quoteId}/apply-rules`).send({}).expect(200);
  await createUser({ email:'owner@example.test', role:'admin', name:'Owner' });
  const owner = await loggedIn('owner@example.test');
  const proposal = await owner.post(`/api/client-portal/proposals/${quoteId}/link`).send({}).expect(200);
  const signer = { signerName: 'Taylor Reed' };
  const accepted = await request(app).post('/api/public' + new URL(proposal.body.url).pathname + '/accept').send(signer).expect(200);
  await sign(accepted.body.signToken);
  const [project] = (await db.execute<{ core_project_id: string; contract_cents: string }>(sql`select core_project_id, contract_cents from proposals.projects where quote_id = ${quoteId}`)).rows;
  const job = project!.core_project_id;
  const [amp] = await db.insert(products).values({ name: 'Patio amplifier', partNumber: 'AMP-TEST', unitPriceCents: 69900, unitCostCents: 32000, isTaxable: true }).returning();
  const body = { requestId: randomUUID(), review: { requestedBy: 'Client on site', ourMistake: false, exception: 'standard' }, kind: 'addition', description: 'Install and configure the patio audio system',
    items: [{ productId: amp!.id, quantity: 1, unitPriceCents: 69900 }], technicians: 3, minutes: 105, separateTrip: false,
    schedule: 'During this visit', discountCents: 5000, reason: 'Internal negotiation' };
  const { body: { coId } } = await pm.post(`/api/lifecycle/jobs/${job}/field-change`).send(body).expect(201);
  const getChange = async () => (await pm.get(`/api/lifecycle/jobs/${job}/change-orders`).expect(200)).body.changeOrders[0];
  const expectHeld = async (status: string) => {
    expect(await getChange()).toMatchObject({ id: coId, status, scopeAccepted: false });
    await pm.post(`/api/proposals/os/change-orders/${coId}/proposal`).send({}).expect(409);
    await pm.post(`/api/lifecycle/jobs/${job}/field-change`).send({ ...body, kind: 'extension', requestId: randomUUID(), parentId: coId }).expect(409);
    expect(await db.select().from(invoices).where(eq(invoices.changeOrderId, coId))).toHaveLength(0);
    const [current] = (await db.execute(sql`select contract_cents, bom from proposals.projects where quote_id = ${quoteId}`)).rows;
    expect(current.contract_cents).toBe(project!.contract_cents);
    expect(JSON.stringify(current.bom)).not.toContain('AMP-TEST');
    expect((await db.execute(sql`select 1 from proposals.change_order_links where lifecycle_change_order_id = ${coId}`)).rows).toHaveLength(0);
  };
  await expectHeld('ready');
  const link = `/api/client-portal/change-orders/${coId}/link`;
  await pm.post(link).send({}).expect(409);
  await owner.post(link).send({}).expect(409);
  await owner.post('/api/lifecycle/change-orders/' + coId + '/approve').send({}).expect(200);
  await expectHeld('approved');
  const { body: { url } } = await pm.post(link).send({}).expect(200);
  const path = '/api/public' + new URL(url).pathname;
  const page = await request(app).get(path).expect(200);
  expect(page.body).toMatchObject({ totalCents: 114900, lines: [], fixedScope: {
    description: body.description, schedule: body.schedule, equipment: [{ name: 'Patio amplifier', quantity: 1 }],
  } });
  expect(JSON.stringify(page.body)).not.toMatch(/negotiation|minutes|discount|unitPrice|technician|hour|costCents|labor/i);
  const first = await request(app).post(path + '/accept').send(signer).expect(200);
  const [d] = await db.select().from(clientDocuments).where(eq(clientDocuments.changeOrderId, coId));
  const [document] = await db.select().from(signDocuments).where(eq(signDocuments.id, d!.signDocumentId!));
  expect(d.signingTotalCents).toBe(114900);
  const text = await pdfText(document!.originalKey);
  expect(text).toContain(body.description);
  expect(text).toContain(body.schedule);
  expect(text).toContain('Patio amplifier');
  expect(text).toContain('Fixed price $1,149.00');
  expect(text).not.toMatch(/negotiation|discount|technician|\$699|\$500|\$250|\$125|\/hr/i);
  await expectHeld('sent');
  await sign(first.body.signToken, true);
  await expectNoPayment(gateway);
  const audit = await db.select({action: signAudit.action}).from(signAudit).where(eq(signAudit.documentId, d!.signDocumentId!));
  for (const action of ['Electronic signature consent', 'Signed', 'Completed']) expect(audit.filter(a => a.action === action)).toHaveLength(1);
  expect(await db.select().from(clientDocuments).where(eq(clientDocuments.changeOrderId, coId)))
    .toMatchObject([{ signedAt: expect.any(Date), acceptedAt: expect.any(Date), acceptedTotalCents: 114900 }]);
  expect(await getChange()).toMatchObject({ id: coId, status: 'sent', scopeAccepted: true, clientSigned: true });
  const bills = await db.select().from(invoices).where(eq(invoices.changeOrderId, coId));
  expect(bills).toMatchObject([{ amountCents: 114900, paidCents: 0, pendingCents: 0, sourceKey: 'change-order:' + coId }]);
  await pm.post(link).send({}).expect(409);
  expect((await request(app).post(path + '/accept').send(signer)).body.accepted).toBe(true);
  const payment = (await request(app).post(path + '/pay').send({}).expect(200)).body;
  expect((await request(app).post(path + '/pay').send({}).expect(200)).body.invoiceId).toBe(payment.invoiceId);
  expect(payment.invoiceId).toBe(bills[0].id);
  expect(await db.select().from(invoices).where(eq(invoices.changeOrderId, coId))).toHaveLength(1);
  await expectNoPayment(gateway);
  const [updated] = (await db.execute<{ contract_cents: string; bom: string }>(sql`select contract_cents, bom from proposals.projects where quote_id = ${quoteId}`)).rows;
  expect(Number(updated!.contract_cents)).toBe(Number(project!.contract_cents) + 114900);
  const bom = typeof updated!.bom === 'string' ? JSON.parse(updated!.bom) : updated!.bom;
  expect(bom.filter((item: { sku: string }) => item.sku === 'AMP-TEST'))
    .toMatchObject([{ name: 'Patio amplifier', productId: expect.any(String), costCents: 32000, taxable: true }]);

  expect((await db.execute(sql`select 1 from proposals.change_order_links where lifecycle_change_order_id = ${coId}`)).rows).toHaveLength(1);
  const extension = await pm.post(`/api/lifecycle/jobs/${job}/field-change`).send({ ...body, requestId: randomUUID(), parentId: coId,
    kind: 'extension', description: 'Add a second patio zone', discountCents: 0, reason: '' }).expect(201);
  expect(await getChange()).toMatchObject({ id: extension.body.coId, status: 'approved', scopeAccepted: false });
  await expectNoPayment(gateway);

  // Only an explicit payment-method choice invokes the fake gateway. No charge is confirmed.
  const intent = await request(app).post(`/api/public/pay/${bills[0].payToken}/intent`)
    .set('Origin', 'http://127.0.0.1').set('Host', '127.0.0.1').send({ method: 'ach' }).expect(200);
  expect(gateway.calls).toMatchObject([{op: 'createPaymentIntent'}]);
  expect(gateway.intents.get(intent.body.intentId)).toMatchObject({amount: 114900, status: 'requires_payment_method', latest_charge: null, payment_method: null});
});

it.each(['standard', 'major', 'dispute', 'margin'])('holds %s scope through an open signature and a decline, including link retries', async exception => {
  await resetDb();
  setProposalsContext(undefined);
  const gateway = createFakeStripe();
  setPayGateway(gateway);
  expect((await stripeState(db)).fake).toBe(true);
  await createUser({ email: 'pm@example.com', role: 'project_manager', name: 'Mike' });
  const pm = await loggedIn('pm@example.com');
  const [client] = await db.insert(customers).values({ displayName: 'Taylor Reed' }).returning();
  const [job] = await db.insert(projects).values({ customerId: client!.id, name: 'Theater', status: 'active', priceCents: 100000 }).returning();
  const input = { requestId: randomUUID(), review: { requestedBy: 'Client on site', ourMistake: false, exception }, kind: 'addition', description: 'Reprogram remote', items: [],
    technicians: 1, minutes: 60, separateTrip: false, schedule: 'Today', discountCents: 0, reason: '' };
  const { body: { coId } } = await pm.post(`/api/lifecycle/jobs/${job!.id}/field-change`).send(input).expect(201);
  const link = `/api/client-portal/change-orders/${coId}/link`;
  const getChange = async () => (await pm.get(`/api/lifecycle/jobs/${job!.id}/change-orders`).expect(200)).body.changeOrders[0];
  if (exception !== 'standard') {
    expect(await getChange()).toMatchObject({ id: coId, status: 'ready', scopeAccepted: false });
    await pm.post(link).send({}).expect(409);
    await createUser({ email: 'owner@example.test', role: 'admin', name: 'Owner' });
    const owner = await loggedIn('owner@example.test');
    await owner.post(`/api/lifecycle/change-orders/${coId}/approve`).send({}).expect(200);
  }
  expect(await getChange()).toMatchObject({ id: coId, status: 'approved', scopeAccepted: false });
  const { body: { url } } = await pm.post(link).send({}).expect(200);
  const path = '/api/public' + new URL(url).pathname;
  const signer = { signerName: 'Taylor Reed' };
  const start = () => request(app).post(path + '/accept').send(signer);
  const attempts = await Promise.all([start(), start()]);
  expect(attempts.map(a => a.status)).toContain(200);
  expect(await db.select().from(signDocuments)).toHaveLength(1);
  expect(await getChange()).toMatchObject({ id: coId, status: 'sent', scopeAccepted: false, clientSigned: false });
  await pm.post(`/api/lifecycle/jobs/${job!.id}/field-change`).send({ ...input, kind: 'extension', requestId: randomUUID(), parentId: coId }).expect(409);
  await request(app).post(path + '/pay').send({}).expect(409);
  await request(app).post(path + '/decline').send({ reason: 'Later' }).expect(200);
  await pm.post(link).send({}).expect(409);
  await start().expect(409);
  expect((await request(app).get(path)).body.state).toBe('declined');
  expect(await db.select().from(signDocuments)).toMatchObject([{ status: 'Voided' }]);
  expect(await getChange()).toMatchObject({ id: coId, scopeAccepted: false, clientSigned: false, clientDeclined: true });
  await request(app).post(path + '/pay').send({}).expect(409);
  expect(await db.select().from(invoices)).toHaveLength(0);
  await expectNoPayment(gateway);
});
