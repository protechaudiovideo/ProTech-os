import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLog, customerLinks, customers, matchReviews } from '@shared/schema';
import { app, db, resetDb } from './helpers';
import { botTokens, listTools } from './projects/bot-tools';

beforeEach(async () => { await resetDb(); });
const call = (token: string, name: string, args: object = {}) =>
  request(app).post('/api/agent/tools/crm_' + name).set('Authorization', 'Bearer ' + token).send(args);
const names = async (token: string) => (await listTools(token)).map(t => t.name);

it('keeps the manage-level review scope and exposes only link status to a CRM reader', async () => {
  const admin = await botTokens('CRM manager', 'admin');
  const reader = await admin.mint(['crm:read']);
  const editor = await (await botTokens()).mint(['crm:write']);
  for (const token of [reader, editor]) {
    const tools = await names(token);
    for (const name of ['duplicate_reviews', 'hidden_customers', 'restore_customer', 'decide_duplicate']) {
      expect(tools).not.toContain('crm_' + name);
      await call(token, name).expect(403);
    }
  }
  const [c] = await db.insert(customers).values({ displayName: 'Link fixture' }).returning();
  const customerId = c.id;
  const [link] = await db.insert(customerLinks).values({ customerId, tokenHash: 'private-hash' }).returning();
  const check = () => call(reader, 'customer_link_status', { customerId });
  expect((await check().expect(200)).body.result).toEqual({ customerId, active: true, createdAt: link.createdAt.toISOString() });
  expect(await db.select().from(customerLinks)).toEqual([link]);
  await db.update(customerLinks).set({ revokedAt: new Date() });
  expect((await check().expect(200)).body.result).toEqual({ customerId, active: false, createdAt: null });
  await db.update(customers).set({ removedAt: new Date() });
  await check().expect(404);
});

it('locks reviewed candidates, excludes imports and job links, and audits one decision without a merge', async () => {
  const { mint, bot } = await botTokens('CRM manager', 'admin');
  const token = await mint(['crm:write']);
  const people = await db.insert(customers).values([{ displayName: 'Alex', notes: 'private-notes' }, { displayName: 'Ali' }]).returning();
  const reviews = await db.insert(matchReviews).values(['possible-duplicate', 'import:test', 'job-link:test', 'possible-duplicate'].map(source => ({
    source, sourceRef: randomUUID(), reason: 'possible_duplicate', label: 'private-label',
    details: { customerIds: people.map(p => p.id), kind: 'email', key: 'private-key' }, payload: { secret: 'private-payload' },
  }))).returning();
  const inbox = async () => (await call(token, 'duplicate_reviews').expect(200)).body.result.items;
  const items = await inbox();
  expect(items).toHaveLength(2);
  expect(JSON.stringify(items)).not.toContain('private-');
  const reviewId = items[0].id;
  const decide = (args: object) => call(token, 'decide_duplicate', { reviewId, decision: 'different', expectedVersion: items[0].version, ...args });
  await decide({ decision: 'same_person' }).expect(400);
  await decide({ reviewId: reviews[1].id }).expect(404);
  await decide({ reviewId: reviews[2].id }).expect(404);
  await db.update(customers).set({ displayName: 'Alexander' }).where(eq(customers.id, people[0].id));
  await decide({}).expect(409);
  const [first, second] = await inbox();
  await decide({ expectedVersion: first.version }).expect(200);
  await decide({ expectedVersion: first.version }).expect(409);
  await decide({ reviewId: second.id, expectedVersion: second.version, decision: 'dismissed' }).expect(200);
  expect(await inbox()).toEqual([]);
  expect((await call(token, 'duplicate_reviews', { reviewId })).body.result.items).toMatchObject([{ status: 'resolved', outcome: 'different' }]);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'review.different'))).toMatchObject([{ actorUserId: bot.id, actorKind: 'bot', entityId: reviewId }]);
  expect((await db.select().from(customers)).every(c => !c.removedAt && !c.mergedIntoId)).toBe(true);
});

it('restores visibility once with the correct record version and verifies by ordinary customer lookup', async () => {
  const token = await (await botTokens('CRM manager', 'admin')).mint(['crm:write']);
  const [c] = await db.insert(customers).values({ displayName: 'Hidden fixture', removedAt: new Date() }).returning();
  const customerId = c.id;
  const hidden = () => call(token, 'hidden_customers', { query: 'Hidden' });
  const [record] = (await hidden()).body.result.items;
  const restore = (expectedUpdatedAt: string) => call(token, 'restore_customer', { customerId, expectedUpdatedAt });
  await restore(new Date(0).toISOString()).expect(409);
  expect((await restore(record.updatedAt).expect(200)).body.result.restored).toBe(true);
  expect((await restore(record.updatedAt).expect(200)).body.result.restored).toBe(false);
  expect((await hidden()).body.result.items).toEqual([]);
  expect((await call(token, 'get_customer', { customerId })).body.result.customer.id).toBe(customerId);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'customer.restored'))).toHaveLength(1);
});
