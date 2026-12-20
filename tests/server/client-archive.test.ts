import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { customers, files, photos, properties, timelineEvents } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { agent, createUser, db, loggedIn, resetDb } from './helpers';

const archive = '/api/crm/client-archive';
const customer = (id: string) => '/api/crm/customers/' + id;
const copies = (id: string) => customer(id) + '/invoice-copies';
const batch = (records: unknown[], apply = true) => ({ apply, archive: { version: 1, records } });
const profile = {
  kind: 'profile', name: 'Avery Sample', url: 'https://app.notion.com/p/' + 'a'.repeat(32),
  preferred: 'Text', communication: 'Confirm the day before.', updated: '2026-12-14',
  sections: [{ title: 'Household', items: ['Partner name unconfirmed'] }],
};
const invoice = {
  kind: 'invoice', realm: '1234', owner: '90', address: '', email: 'AVERY@example.invalid',
  copy: {
    id: '115', number: 'QB-115', clientName: 'Sample, Avery', date: '2026-01-01', dueDate: null,
    currency: 'USD', totalCents: 15000, balanceCents: 2500, taxCents: null, asOf: '2026-12-16',
    lines: [{ name: 'Service', description: 'Inspection', quantity: '1', rate: '150', amountCents: 15000 }],
  },
};

let admin: Awaited<ReturnType<typeof loggedIn>>;
let clientId: string;
let otherId: string;

beforeEach(async () => {
  await resetDb();
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  await createUser({ email: 'archive@example.com', role: 'admin' });
  admin = await loggedIn('archive@example.com');
  const [client, other] = await db.insert(customers).values([
    { displayName: profile.name, email: 'avery@example.invalid', notes: 'Keep these notes.\n' + profile.url },
    { displayName: 'Example Store', email: 'store@example.invalid' },
  ]).returning();
  clientId = client!.id;
  otherId = other!.id;
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe('CRM reference copies', () => {
  it('uses saved QuickBooks invoices for Photos while live sync is off, without disclosing the copy', async () => {
    await createUser({ email: 'field@example.com', role: 'project_manager' });
    const field = await loggedIn('field@example.com');
    const [file] = await db.insert(files).values({ module: 'photos', storageKey: 'test', filename: 'test.jpg',
      contentType: 'image/jpeg', size: 1, sha256: '0'.repeat(64) }).returning();
    await db.insert(photos).values({ originalFileId: file!.id, customerId: clientId, source: 'app', takenAt: new Date() });
    const worked = '/api/photos/projects?scope=worked';
    const consult = '/api/photos/projects?scope=consultations';
    await admin.post(archive).send(batch([profile, { ...invoice, copy: { ...invoice.copy, totalCents: 0 } }])).expect(200);
    expect((await field.get(worked).expect(200)).body.total).toBe(0);
    expect((await field.get(consult).expect(200)).body.total).toBe(1);
    await admin.post(archive).send(batch([invoice])).expect(200);
    const matched = await field.get(worked).expect(200);
    expect(matched.body.projects).toMatchObject([{ customerId: clientId }]);
    expect(JSON.stringify(matched.body)).not.toMatch(/QB-115|inspection|invoice|cents|balance/i);
    expect((await field.get(consult).expect(200)).body.total).toBe(0);
    await field.get(copies(clientId)).expect(403);
  });

  it('rechecks a saved invoice when a client site is recovered later, without changing invoice access', async () => {
    const [file] = await db.insert(files).values({ module: 'photos', storageKey: 'past', filename: 'past.jpg',
      contentType: 'image/jpeg', size: 1, sha256: '0'.repeat(64) }).returning();
    await db.insert(photos).values({ originalFileId: file!.id, customerId: clientId, source: 'app', takenAt: new Date() });
    const worked = async () => (await admin.get('/api/photos/projects?scope=worked').expect(200)).body.total;
    const saved = { ...invoice, email: '', address: 'Avery Sample, 42 Elm Street, Test, NJ 08033' };
    await admin.post(archive).send(batch([saved])).expect(200);
    expect(await worked()).toBe(0); // name alone
    await db.insert(properties).values({ customerId: clientId, address1: '42 Elm St', postalCode: '08033' });
    expect(await worked()).toBe(1);
    expect((await admin.get(copies(clientId))).body.invoices).toEqual([]);
    await db.update(customers).set({ displayName: 'Avery Sample' }).where(eq(customers.id, otherId));
    await db.insert(properties).values({ customerId: otherId, address1: '42 Elm St', postalCode: '08033' });
    expect(await worked()).toBe(0); // shared identity
  });

  it('previews without writes, seals imports, reuses exact Notion references and updates in place', async () => {
    const uuid = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    await db.insert(timelineEvents).values({
      customerId: otherId, module: 'import:notion', sourceRef: `notion:${uuid}:profile`,
      kind: 'document', title: 'Client profile', occurredAt: new Date(),
    });
    const second = { ...profile, name: 'Example Store', url: 'https://app.notion.com/p/' + uuid.replaceAll('-', '') };
    const records = [profile, second, invoice];
    const preview = await admin.post(archive).send(batch(records, false)).expect(200);
    expect(preview.body).toMatchObject({ clients: 2, profiles: 2, invoices: 1, unmatchedProfiles: 0, unmatchedInvoices: 0 });
    expect((await db.execute(sql`select 1 from core.client_archive`)).rows).toHaveLength(0);
    await admin.post(archive).send(batch(records)).expect(200);
    expect((await admin.get(customer(otherId) + '/profile')).body.profile).toEqual(second);
    const changed = { ...profile, preferred: 'Phone', updated: '2026-12-17' };
    await admin.post(archive).send(batch([changed, second, invoice])).expect(200);
    const rows = await db.execute(sql`select sealed_data from core.client_archive`);
    expect(rows.rows).toHaveLength(3);
    expect(JSON.stringify(rows.rows)).not.toMatch(/Confirm the day before|Inspection|example\.invalid|notion\.com/);
    const detail = await admin.get(customer(clientId) + '/profile').expect(200);
    expect(detail.headers['cache-control']).toContain('no-store');
    expect(detail.body.profile).toEqual(changed);
    expect((await admin.get(customer(clientId))).body.customer.notes).toBe('Keep these notes.\n' + profile.url);
  });

  it('reserves imports and review for admins and invoice details and PDFs for finance staff', async () => {
    await createUser({ email: 'field@example.com', role: 'project_manager' });
    const field = await loggedIn('field@example.com');
    await field.post(archive).send(batch([invoice], false)).expect(403);
    await field.post(archive).send(batch([invoice])).expect(403);
    await field.get(archive + '/review').expect(403);
    await field.post(archive + '/link').send({ key: 'a'.repeat(64), customerId: clientId }).expect(403);
    await admin.post(archive).send(batch([profile, invoice])).expect(200);
    await agent().get(copies(clientId)).expect(401);
    await field.get(copies(clientId)).expect(403);
    expect((await field.get(customer(clientId) + '/profile').expect(200)).body.profile).toEqual(profile);
    const list = await admin.get(copies(clientId)).expect(200);
    expect(list.headers['cache-control']).toContain('no-store');
    expect(list.body.invoices).toHaveLength(1);
    const copy = list.body.invoices[0];
    expect(copy).toMatchObject({ number: 'QB-115', balanceCents: 2500, totalCents: 15000 });
    expect(copy).not.toHaveProperty('lines');
    expect(copy.originalUrl).toMatch(/^https:\/\/qbo\.intuit\.com\//);
    await field.get(copy.pdfUrl).expect(403);
    await agent().get(copy.pdfUrl).expect(401);
    await admin.get(copy.pdfUrl.replace(clientId, otherId)).expect(404);
    const pdf = await admin.get(copy.pdfUrl).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.headers['content-disposition']).toContain('inline');
    expect(pdf.headers['cache-control']).toContain('no-store');
    expect(pdf.headers['x-content-type-options']).toBe('nosniff');
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
    await db.update(customers).set({ removedAt: new Date() }).where(eq(customers.id, clientId));
    await admin.get(copy.pdfUrl).expect(404);
  });

  it('holds name-only invoices and unlinked profiles for review, then links only the chosen group', async () => {
    const noMatch = { ...invoice, email: '' };
    const older = { ...noMatch, copy: { ...invoice.copy, id: '116', number: 'QB-116', date: '2025-01-15', balanceCents: 0 } };
    const unknown = { ...profile, url: 'https://app.notion.com/p/' + 'c'.repeat(32) };
    const records = [older, noMatch, unknown];
    const imported = await admin.post(archive).send(batch(records)).expect(200);
    expect(imported.body).toMatchObject({ unmatchedInvoices: 2, unmatchedProfiles: 1, clients: 0 });
    expect((await admin.get(copies(clientId))).body.invoices).toEqual([]);
    const review = await admin.get(archive + '/review').expect(200);
    expect(review.body.groups).toHaveLength(2);
    const group = review.body.groups.find((row: { kind: string }) => row.kind === 'invoice');
    expect(group.count).toBe(2);
    const link = { key: group.key, customerId: otherId };
    expect((await admin.post(archive + '/link').send(link).expect(200)).body.linked).toBe(2);
    await admin.post(archive + '/link').send({ ...link, customerId: clientId }).expect(400);
    await admin.post(archive).send(batch(records)).expect(200);
    expect((await admin.get(copies(otherId))).body.invoices.map((row: { number: string }) => row.number)).toEqual(['QB-115', 'QB-116']);
    expect((await admin.get(copies(clientId))).body.invoices).toEqual([]);
    expect((await admin.get(archive + '/review')).body.groups).toMatchObject([{ kind: 'profile', count: 1 }]);
  });

  it('keeps conflicting contact and site evidence or repeated Notion links unresolved', async () => {
    await db.update(customers).set({ notes: profile.url }).where(eq(customers.id, otherId));
    await db.insert(properties).values({ customerId: otherId, address1: '77 Test Road', postalCode: '12345' });
    const conflict = { ...invoice, address: '77 Test Rd, Example, NY 12345' };
    const result = await admin.post(archive).send(batch([profile, conflict])).expect(200);
    expect(result.body).toMatchObject({ clients: 0, unmatchedInvoices: 1, unmatchedProfiles: 1 });
    for (const id of [clientId, otherId]) {
      expect((await admin.get(customer(id) + '/profile')).body.profile).toBeNull();
      expect((await admin.get(copies(id))).body.invoices).toEqual([]);
    }
  });

  it('rejects duplicate sources, changed QuickBooks owners, invalid profile URLs and stale batches atomically', async () => {
    await admin.post(archive).send(batch([invoice, invoice])).expect(400);
    await admin.post(archive).send(batch([{ ...profile, url: 'https://example.invalid/' }])).expect(400);
    await admin.post(archive).send(batch([invoice])).expect(200);
    await admin.post(archive).send(batch([{ ...invoice, owner: '99' }])).expect(400);
    const stale = { ...invoice, copy: { ...invoice.copy, asOf: '2026-12-01', balanceCents: 0 } };
    await admin.post(archive).send(batch([profile, stale])).expect(400);
    expect((await admin.get(customer(clientId) + '/profile')).body.profile).toBeNull();
    expect((await admin.get(copies(clientId))).body.invoices).toMatchObject([{ balanceCents: 2500 }]);
  });
});
