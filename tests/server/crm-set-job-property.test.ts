import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLog, customers, projects, properties, userPermissionOverrides } from '@shared/schema';
import { app, db, resetDb } from './helpers';
import { botTokens, listTools } from './projects/bot-tools';

beforeEach(async () => { await resetDb(); });

const call = (token: string, args: object) =>
  request(app).post('/api/agent/tools/crm_set_job_property').set('Authorization', 'Bearer ' + token).send(args);

async function fixture() {
  const [customer, other] = await db.insert(customers).values([{ displayName: 'Client' }, { displayName: 'Other' }]).returning();
  const [billing, site] = await db.insert(properties).values([
    { customerId: customer.id, address1: '1 Main St', isBilling: true },
    { customerId: customer.id, address1: '1 Main St', label: 'Service site', isBilling: false },
  ]).returning();
  const [foreign] = await db.insert(properties).values({ customerId: other.id, address1: '2 Other Rd' }).returning();
  const [job] = await db.insert(projects).values({ name: 'Job', number: 'P-1', customerId: customer.id }).returning();
  return { customer, billing, site, foreign, job };
}

it('requires CRM write scope and the matching role level', async () => {
  const { bot, mint } = await botTokens('CRM fixture', 'virtual_assistant');
  const writer = await mint(['crm:write']);
  const reader = await mint(['crm:read']);
  const names = async (token: string) => (await listTools(token)).map(t => t.name).includes('crm_set_job_property');
  expect(await names(writer)).toBe(true);
  expect(await names(reader)).toBe(false);
  const f = await fixture();
  await call(reader, { jobId: f.job.id, propertyId: f.site.id }).expect(403);
  await db.insert(userPermissionOverrides).values({ userId: bot.id, module: 'crm', level: 'view' });
  await call(writer, { jobId: f.job.id, propertyId: f.site.id }).expect(403);
  expect((await db.select().from(projects).where(eq(projects.id, f.job.id)))[0].propertyId).toBeNull();
});

it('links a job with no property to its own customer site, audits once and is idempotent', async () => {
  const { mint } = await botTokens('CRM fixture', 'virtual_assistant');
  const token = await mint(['crm:read', 'crm:write']);
  const f = await fixture();
  await call(token, { jobId: f.job.id, propertyId: f.site.id, extra: 1 }).expect(400);
  await call(token, { jobId: randomUUID(), propertyId: f.site.id }).expect(404);
  await call(token, { jobId: f.job.id, propertyId: f.foreign.id }).expect(400);
  await call(token, { jobId: f.job.id, propertyId: randomUUID() }).expect(400);
  expect((await db.select().from(projects).where(eq(projects.id, f.job.id)))[0].propertyId).toBeNull();

  const ok = (await call(token, { jobId: f.job.id, propertyId: f.site.id }).expect(200)).body.result;
  expect(ok).toEqual({ jobId: f.job.id, propertyId: f.site.id, changed: true, isBilling: false });
  expect((await db.select().from(projects).where(eq(projects.id, f.job.id)))[0].propertyId).toBe(f.site.id);
  const again = (await call(token, { jobId: f.job.id, propertyId: f.site.id }).expect(200)).body.result;
  expect(again.changed).toBe(false);
  const audits = await db.select().from(auditLog).where(and(eq(auditLog.action, 'job.property_set'), eq(auditLog.entityId, f.job.id)));
  expect(audits).toHaveLength(1);
  expect(audits[0].after).toMatchObject({ propertyId: f.site.id });

  await call(token, { jobId: f.job.id, propertyId: f.billing.id }).expect(409);
  expect((await db.select().from(projects).where(eq(projects.id, f.job.id)))[0].propertyId).toBe(f.site.id);
  const props = await db.select().from(properties).where(eq(properties.customerId, f.customer.id));
  expect(props.map(p => [p.id, p.isBilling]).sort()).toEqual([[f.billing.id, true], [f.site.id, false]].sort());
});
