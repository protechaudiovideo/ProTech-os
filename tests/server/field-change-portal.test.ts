import { randomBytes, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { clientDocuments, customers, invoices, products, projects, properties, signDocuments } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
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

async function sign(signToken: string) {
  const path = '/api/public/sign/' + signToken;
  const { body: view } = await request(app).get(path).expect(200);
  const values: Record<string, string> = {}, methods: Record<string, string> = {};
  for (const f of view.fields) {
    values[f.id] = f.type === 'signature' ? PNG : 'x';
    if (f.type === 'signature') methods[f.id] = 'typed';
  }
  const result = await request(app).post(path).send({ consent: true, values, methods }).expect(200);
  expect(result.body.completed).toBe(true);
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

it('PM field link shows only agreed scope and fixed price, then signs, invoices and adds to a native contract once', async () => {
  await resetDb();
  setProposalsContext(undefined);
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
  const proposal = await pm.post(`/api/client-portal/proposals/${quoteId}/link`).send({}).expect(200);
  const signer = { signerName: 'Taylor Reed' };
  const accepted = await request(app).post('/api/public' + new URL(proposal.body.url).pathname + '/accept').send(signer).expect(200);
  await sign(accepted.body.signToken);
  const [project] = (await db.execute<{ core_project_id: string; contract_cents: string }>(sql`select core_project_id, contract_cents from proposals.projects where quote_id = ${quoteId}`)).rows;
  const job = project!.core_project_id;
  const [amp] = await db.insert(products).values({ name: 'Patio amplifier', partNumber: 'AMP-TEST', unitPriceCents: 69900, unitCostCents: 32000, isTaxable: true }).returning();
  const body = { requestId: randomUUID(), kind: 'addition', description: 'Install and configure the patio audio system',
    items: [{ productId: amp!.id, quantity: 1, unitPriceCents: 69900 }], minutes: 105, separateTrip: false,
    schedule: 'During this visit', discountCents: 5000, reason: 'Internal negotiation' };
  const { body: { coId } } = await pm.post(`/api/lifecycle/jobs/${job}/field-change`).send(body).expect(201);
  await pm.post(`/api/proposals/os/change-orders/${coId}/proposal`).send({}).expect(409);
  const link = `/api/client-portal/change-orders/${coId}/link`;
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
  const text = await pdfText(document!.originalKey);
  expect(text).toContain(body.description);
  expect(text).toContain(body.schedule);
  expect(text).toContain('Patio amplifier');
  expect(text).toContain('Fixed price $1,149.00');
  expect(text).not.toMatch(/negotiation|discount|technician|\$699|\$500|\$250|\/hr/i);
  await sign(first.body.signToken);
  await pm.post(link).send({}).expect(409);
  expect((await request(app).post(path + '/accept').send(signer)).body.accepted).toBe(true);
  const payment = (await request(app).post(path + '/pay').send({}).expect(200)).body;
  expect((await request(app).post(path + '/pay').send({}).expect(200)).body.invoiceId).toBe(payment.invoiceId);
  const bills = await db.select().from(invoices).where(eq(invoices.changeOrderId, coId));
  expect(bills).toMatchObject([{ amountCents: 114900, sourceKey: 'change-order:' + coId }]);
  const [updated] = (await db.execute<{ contract_cents: string; bom: string }>(sql`select contract_cents, bom from proposals.projects where quote_id = ${quoteId}`)).rows;
  expect(Number(updated!.contract_cents)).toBe(Number(project!.contract_cents) + 114900);
  const bom = typeof updated!.bom === 'string' ? JSON.parse(updated!.bom) : updated!.bom;
  expect(bom).toContainEqual(expect.objectContaining({ name: 'Patio amplifier', sku: 'AMP-TEST', productId: expect.any(String), costCents: 32000, taxable: true }));
});

it('a declined field change remains declined, even after opening a signature or retrying a link', async () => {
  await resetDb();
  setProposalsContext(undefined);
  await createUser({ email: 'pm@example.com', role: 'project_manager', name: 'Mike' });
  const pm = await loggedIn('pm@example.com');
  const [client] = await db.insert(customers).values({ displayName: 'Taylor Reed' }).returning();
  const [job] = await db.insert(projects).values({ customerId: client!.id, name: 'Theater', status: 'active', priceCents: 100000 }).returning();
  const input = { requestId: randomUUID(), kind: 'addition', description: 'Reprogram remote', items: [],
    minutes: 60, separateTrip: false, schedule: 'Today', discountCents: 0, reason: '' };
  const { body: { coId } } = await pm.post(`/api/lifecycle/jobs/${job!.id}/field-change`).send(input).expect(201);
  const link = `/api/client-portal/change-orders/${coId}/link`;
  const { body: { url } } = await pm.post(link).send({}).expect(200);
  const path = '/api/public' + new URL(url).pathname;
  const signer = { signerName: 'Taylor Reed' };
  const start = () => request(app).post(path + '/accept').send(signer);
  const attempts = await Promise.all([start(), start()]);
  expect(attempts.map(a => a.status)).toContain(200);
  expect(await db.select().from(signDocuments)).toHaveLength(1);
  await request(app).post(path + '/decline').send({ reason: 'Later' }).expect(200);
  await pm.post(link).send({}).expect(409);
  await start().expect(409);
  expect((await request(app).get(path)).body.state).toBe('declined');
  expect(await db.select().from(signDocuments)).toMatchObject([{ status: 'Voided' }]);
  expect(await db.select().from(invoices)).toHaveLength(0);
});
