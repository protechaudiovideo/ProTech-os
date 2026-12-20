import { beforeEach, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { contacts, customers, properties } from '@shared/schema';
import { getDb } from '../../server/db';
import { reconcileAccounts } from '../../server/money/dtools-accounts';

const db = getDb();
beforeEach(async () => {
  await db.execute(sql`truncate core.customers cascade`);
});
const address = {
  address1: '1 Example Drive',
  address2: null,
  city: 'Media',
  state: 'PA',
  postalCode: '19063',
  country: 'USA',
};
const base = {
  accountName: 'Morgan Example',
  type: 'Individual',
  isActive: true,
  email: 'morgan@example.test',
  phone: '2155550142',
  mobile: null,
  crmNumber: null,
  crmActive: null,
  matchBasis: 'verified',
  salesperson: null,
  billingAddress: address,
  sites: [{ ...address, name: 'Home' }],
  contacts: ['Morgan', 'Avery'].map((firstName) => ({
    firstName,
    lastName: 'Example',
    title: null,
    company: null,
    email: null,
    mobile: null,
    phone: null,
    address,
    isActive: true,
  })),
};
function row(key: string, customerId: string | null = null, changes: Record<string, unknown> = {}) {
  return {
    kind: 'account',
    key,
    data: { ...base, accountNumber: key, status: customerId ? 'linked' : 'new', customerId, ...changes },
  };
}
type Input = ReturnType<typeof row>;
const apply = (rows: Input[], preview = false) => db.transaction((tx) => reconcileAccounts(tx, rows, preview));

it('previews without writing and serializes concurrent imports with one home and two contacts', async () => {
  const input = [row('C-1')];
  expect((await apply(input, true)).get('C-1')).toBeNull();
  expect(await db.select().from(customers)).toHaveLength(0);
  const [a, b] = await Promise.all([apply(input), apply(input)]);
  expect(a.get('C-1')).toBeTruthy();
  expect(a.get('C-1')).toBe(b.get('C-1'));
  expect(await db.select().from(customers)).toHaveLength(1);
  expect(await db.select().from(properties)).toMatchObject([{ label: 'Home', isBilling: true }]);
  expect(await db.select().from(contacts)).toHaveLength(2);
});

it('links only the existing manual client number, preserving local activity and fields', async () => {
  const [c] = await db
    .insert(customers)
    .values({ displayName: base.accountName, source: 'manual', email: base.email, notes: 'Local only' })
    .returning();
  const input = [row('C-2', c.id, { isActive: false })];
  await apply(input, true);
  expect((await db.select().from(customers))[0].number).toBeNull();
  expect((await apply(input)).get('C-2')).toBe(c.id);
  expect(await db.select().from(customers)).toMatchObject([
    { number: 'C-2', notes: 'Local only', isActive: true, source: 'manual' },
  ]);
});

it('keeps a previously merged alias under its matching canonical record', async () => {
  const [c] = await db
    .insert(customers)
    .values({ displayName: base.accountName, number: 'C-4', email: base.email, phone: base.phone })
    .returning();
  await db.insert(properties).values({ ...address, customerId: c.id });
  await db.insert(customers).values({ displayName: base.accountName, number: 'C-3', mergedIntoId: c.id });
  const input = ['C-3', 'C-4'].map((k) => row(k, c.id, { crmNumber: 'C-4' }));
  expect([...(await apply(input)).values()]).toEqual([c.id, c.id]);
  expect(await db.select().from(customers)).toHaveLength(2);
});

it('blocks hidden conflicts, duplicate source keys and collisions with newly added contacts', async () => {
  await expect(apply([row('C-1'), row('C-1')])).rejects.toThrow(/duplicate/);
  await expect(apply([row('C-1'), row('C-2')])).rejects.toThrow(/review/);
  expect(await db.select().from(customers)).toHaveLength(0);
  const [c] = await db.insert(customers).values({ displayName: 'Other', removedAt: new Date() }).returning();
  await db.insert(contacts).values({ customerId: c.id, name: 'Other', phone: '+1 (215) 555-0142' });
  await expect(apply([row('C-1')])).rejects.toThrow(/review/);
  await expect(apply([row('C-2', c.id)])).rejects.toThrow(/review/);
});

it('does not accept a stale, reassigned number or name-only manual match', async () => {
  const [c] = await db.insert(customers).values({ displayName: base.accountName, source: 'manual' }).returning();
  await expect(apply([row('C-5', c.id)])).rejects.toThrow(/review/);
  await db.insert(customers).values({ displayName: 'Another', number: 'C-5' });
  await expect(apply([row('C-5', c.id, { crmNumber: 'C-5' })])).rejects.toThrow(/review/);
});
