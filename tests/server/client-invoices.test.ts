import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { accountingLinks, customers, files, photos, properties, qboConnection } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { setQboFetch } from '../../server/money/qbo';
import { clientWorkHistory } from '../../server/crm/client-invoices';
import { agent, createUser, db, loggedIn, resetDb } from './helpers';

const parent = { Id: '101', DisplayName: 'Lane, Avery', PrimaryEmailAddr: { Address: 'avery@example.invalid' } };
const invoice = { Id: '21', CustomerRef: { value: '103' }, DocNumber: 'Q-003', TxnDate: '2022-01-15', TotalAmt: 98.33, Balance: 1.4 };
const pdf = '%PDF-1.7\n% Example invoice\n%%EOF';
const json = (value: unknown) => Response.json(value);

let viewer: Awaited<ReturnType<typeof loggedIn>>;
let clientId: string;
let path: string;
let people: unknown[];
let invoices: Array<typeof invoice>;
let requested: string[];
let pdfBody: string;

beforeEach(async () => {
  await resetDb();
  vi.stubEnv('QBO_CLIENT_ID', 'fake-client');
  vi.stubEnv('QBO_CLIENT_SECRET', 'fake-secret');
  vi.stubEnv('APP_URL', 'https://example.invalid');
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  await createUser({ email: 'office@example.com', role: 'admin' });
  viewer = await loggedIn('office@example.com');
  const [row] = await db.insert(customers).values({ displayName: 'Avery Lane', email: 'avery@example.invalid' }).returning();
  clientId = row!.id;
  path = '/api/crm/customers/' + clientId + '/quickbooks-invoices';
  await db.insert(qboConnection).values({
    id: 'default', realmId: '123', connectedAt: new Date(),
    sealedTokens: seal({ accessToken: 'fake-access', refreshToken: 'fake-refresh', accessExpiresAt: Date.now() + 3600_000 }),
  });
  requested = [];
  pdfBody = pdf;
  people = [
    { Id: '103', Job: true, ParentRef: { value: '102' }, Active: false },
    { Id: '102', Job: true, ParentRef: { value: '101' } }, parent,
    { Id: '104', DisplayName: 'Avery Lane' },
  ];
  invoices = [invoice];
  setQboFetch(async (url, init) => {
    const target = new URL(url);
    const query = target.searchParams.get('query') ?? '';
    requested.push(query || target.pathname);
    if (init?.method !== 'GET') throw new Error('No writes');
    if (query.startsWith('SELECT * FROM Customer WHERE Active IN (true, false)')) return json({ QueryResponse: { Customer: people } });
    if (query.startsWith("SELECT * FROM Invoice WHERE CustomerRef IN ('101','102','103')")) {
      const start = Number(/STARTPOSITION (\d+)/.exec(query)?.[1]) - 1;
      return json({ QueryResponse: { Invoice: invoices.slice(start, start + 1000) } });
    }
    if (target.pathname.endsWith('/invoice/21')) return json({ Invoice: invoices[0] });
    if (target.pathname.endsWith('/invoice/21/pdf')) return new Response(pdfBody, { headers: { 'Content-Type': 'application/pdf' } });
    throw new Error('Unexpected QuickBooks request');
  });
});

afterEach(() => {
  setQboFetch(null);
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe('Client QuickBooks invoice archive', () => {
  it.each([['open', 98, 1], ['paid', 98, 0], ['void', 0, 0]] as const)(
    'filters client photo folders using a verified nested QuickBooks job (%s) without exposing billing data',
    async (_, total, balance) => {
      invoices = [{ ...invoice, TotalAmt: total, Balance: balance }];
      const [file] = await db.insert(files).values({ module: 'photos', storageKey: 'photo-test', filename: 'test.jpg',
        contentType: 'image/jpeg', size: 1, sha256: '0'.repeat(64) }).returning();
      await db.insert(photos).values({ originalFileId: file!.id, customerId: clientId, source: 'app', takenAt: new Date() });
      await viewer.get('/api/photos/projects').expect(200);
      expect(requested).toEqual([]);
      const worked = await viewer.get('/api/photos/projects?scope=worked').expect(200);
      const consult = await viewer.get('/api/photos/projects?scope=consultations').expect(200);
      expect(worked.body).toMatchObject({ total: total ? 1 : 0, historyLimited: false });
      expect(consult.body.total).toBe(total ? 0 : 1);
      expect(JSON.stringify(worked.body)).not.toMatch(/Q-003|invoice|cents|balance|realm/i);
      expect(requested).toHaveLength(2);
    },
  );

  it('keeps uncertain clients out of both history filters and retries failed lookups', async () => {
    const saved = people;
    people = [...people, { ...parent, Id: '105' }];
    await expect(clientWorkHistory(db, [clientId])).resolves.toMatchObject({ ambiguous: [clientId], invoiced: [] });
    people = saved;
    const [second] = await db.insert(customers).values({ displayName: 'Other' }).returning();
    const clients = [clientId, second!.id];
    invoices = [{ ...invoice, CustomerRef: { value: '999' } }];
    await expect(clientWorkHistory(db, clients)).rejects.toMatchObject({ status: 503 });
    invoices = [invoice];
    await expect(clientWorkHistory(db, clients)).resolves.toMatchObject({ invoiced: [clientId], ambiguous: [] });
  });

  it('includes historical, open and paid invoices for nested jobs, paginates and loads the original only on click', async () => {
    invoices.push(...Array.from({ length: 1000 }, (_, i) => ({
      ...invoice, Id: String(1000 + i), TxnDate: '2020-12-31', Balance: 0, CustomerRef: { value: '101' },
    })));
    const res = await viewer.get(path).expect(200);
    expect(res.body.state).toBe('connected');
    expect(res.body.invoices).toHaveLength(1001);
    const first = res.body.invoices[0];
    expect(first).toMatchObject({ id: '21', number: 'Q-003', date: '2022-01-15', totalCents: 9833, balanceCents: 140, currency: 'USD' });
    expect(res.body.invoices[1].balanceCents).toBe(0);
    expect(requested).toHaveLength(3);
    expect(requested[2]).toContain('STARTPOSITION 1001');
    const document = await viewer.get(first.pdfUrl).expect(200);
    expect(document.headers['content-type']).toContain('application/pdf');
    expect(document.headers['cache-control']).toContain('no-store');
    expect(document.headers['content-disposition']).toContain('inline');
    expect(document.body.toString()).toBe(pdf);
    expect(requested.at(-1)).toBe('/v3/company/123/invoice/21/pdf');
  });

  it('checks current ownership, company, and CRM visibility on every PDF request', async () => {
    const url = (await viewer.get(path)).body.invoices[0].pdfUrl;
    invoices = [{ ...invoice, CustomerRef: { value: '104' } }];
    await viewer.get(url).expect(404);
    invoices = [invoice];
    await db.update(qboConnection).set({ realmId: '987' });
    await viewer.get(url).expect(404);
    await db.update(customers).set({ removedAt: new Date() }).where(eq(customers.id, clientId));
    await viewer.get(path).expect(404);
    await viewer.get(url).expect(404);
    expect(requested.some(r => r.endsWith('/pdf'))).toBe(false);
  });

  it('denies finance data before querying QuickBooks for anonymous or field sessions', async () => {
    await createUser({ email: 'field@example.com', role: 'project_manager' });
    const field = await loggedIn('field@example.com');
    await agent().get(path).expect(401);
    await field.get(path).expect(403);
    await field.get(path + '/21/pdf').expect(403);
    expect(requested).toHaveLength(0);
  });

  it('never assigns invoices by name alone, duplicate names and emails, or conflicting links', async () => {
    people = [{ Id: '101', DisplayName: 'Avery Lane' }];
    expect((await viewer.get(path)).body).toEqual({ state: 'unmatched', invoices: [] });
    people = [parent, { ...parent, Id: '102' }];
    expect((await viewer.get(path)).body).toEqual({ state: 'ambiguous', invoices: [] });
    people = [parent];
    await db.insert(accountingLinks).values({ localType: 'customer', localId: randomUUID(), qboType: 'Customer', qboId: '101' });
    expect((await viewer.get(path)).body).toEqual({ state: 'ambiguous', invoices: [] });
    expect(requested.every(sql => sql.includes('FROM Customer'))).toBe(true);
  });

  it('accepts an exact name with a matching full site and postal code but rejects a duplicate client', async () => {
    people[2] = { Id: '101', DisplayName: 'Avery Lane', BillAddr: { Line1: '101 Main St.', PostalCode: '19103' } };
    await db.insert(properties).values({ customerId: clientId, address1: '101 Main Street', postalCode: '19103' });
    expect((await viewer.get(path)).body.state).toBe('connected');
    people[2] = parent;
    await db.insert(customers).values({ displayName: 'Avery Lane', email: 'avery@example.invalid' });
    expect((await viewer.get(path)).body).toEqual({ state: 'ambiguous', invoices: [] });
  });

  it('does not display invalid documents or claim empty history during a failure or disconnection', async () => {
    const url = (await viewer.get(path)).body.invoices[0].pdfUrl;
    pdfBody = '<html>Login expired</html>';
    await viewer.get(url).expect(502);
    setQboFetch(async () => new Response('Unavailable', { status: 503 }));
    expect((await viewer.get(path)).body).toEqual({ state: 'unavailable', invoices: [] });
    vi.stubEnv('QBO_CLIENT_ID', undefined);
    resetEnvCache();
    expect((await viewer.get(path)).body).toEqual({ state: 'not_connected', invoices: [] });
  });
});
