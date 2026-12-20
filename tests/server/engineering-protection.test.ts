import { sql } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import { projects, purchaseOrders } from '@shared/schema';
import { lockProtection, protection, recordPresentation } from '../../server/engineering/protection';
import { createUser, db, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  await db.execute(sql`
    insert into proposals.tenants (id,name,company,created_at,updated_at) values ('protech','Test','{}','today','today');
    insert into proposals.clients (id,tenant_id,name,rev,created_at,updated_at) values ('c','protech','Client',1,'today','today');
    insert into proposals.opportunities (id,tenant_id,client_id,name,stage,rev,created_at,updated_at) values
      ('o','protech','c','Room','discovery',1,'today','today'), ('other','protech','c','Room','discovery',1,'today','today');
    insert into proposals.quotes (id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at,parent_quote_id)
      values ('first','protech','o','Q1',1,'open','','{}',1,'today','today',null),
        ('copy','protech','o','Q2',2,'open','','{}',2,'today','today','first'),
        ('unrelated','protech','other','Q3',1,'open','','{}',3,'today','today',null);
    insert into proposals.publications (id,tenant_id,quote_id,quote_number,quote_version,fingerprint,document,created_at)
      values ('snapshot','protech','first','Q1',1,'private','{}','today');
  `);
});

it('allows private captures but remembers Present after reopening, copying and activity rotation', async () => {
  expect((await protection(db, 'copy')).status).toBe('internal');
  await db.execute(sql`update proposals.quotes set status='presented', rev=4 where id='first';
    update proposals.quotes set status='open', rev=5 where id='first'`);
  expect((await protection(db, 'copy')).status).toBe('protected');
  expect((await protection(db, 'unrelated')).status).toBe('internal');
  await db.execute(sql`update proposals.quotes set status='accepted' where id='first'`);
  expect((await protection(db, 'copy')).status).toBe('accepted');
});

it('records an offline presentation once, with actor and revision, without sharing the snapshot', async () => {
  const user = await createUser({ email: 'designer@example.test', role: 'admin' });
  expect(await recordPresentation(db, 'copy', user.id)).toBe(true);
  expect(await recordPresentation(db, 'copy', user.id)).toBe(false);
  expect((await protection(db, 'first')).status).toBe('protected');
  const { rows } = await db.execute(sql`select e.recorded_by, e.quote_rev::int, q.status, p.shared_at
    from core.engineering_presentations e join proposals.quotes q on q.id=e.quote_id
    cross join proposals.publications p where e.quote_id='copy'`);
  expect(rows).toEqual([{ recorded_by: user.id, quote_rev: 2, status: 'open', shared_at: null }]);
});

it('holds imported or incomplete history and covers shared links across opportunities on one job', async () => {
  const [job] = await db.insert(projects).values({ name: 'Example' }).returning();
  await db.execute(sql`update proposals.opportunities set core_project_id=${job.id}`);
  await db.execute(sql`update proposals.publications set shared_at='today' where id='snapshot'`);
  expect((await protection(db, 'unrelated')).status).toBe('protected');
  await db.execute(sql`update proposals.quotes set source='dtools' where id='first'`);
  expect((await protection(db, 'copy')).status).toBe('uncertain');
  await db.execute(sql`update proposals.quotes set source='', parent_quote_id='lost' where id='first'`);
  expect((await protection(db, 'copy')).status).toBe('uncertain');
});

it('a competing claim must complete before the writer inspects the order, and placement survives cancellation', async () => {
  const [job] = await db.insert(projects).values({ name: 'Example' }).returning();
  await db.execute(sql`update proposals.opportunities set core_project_id=${job.id} where id='o'`);
  await db.execute(sql`insert into projects.projects (id,name,core_project_id) values ('materials','Room',${job.id})`);
  const [order] = await db
    .insert(purchaseOrders)
    .values({
      projectId: 'materials',
      status: 'approved',
      vendor: 'Example',
      poName: 'PO',
      shipToLabel: 'Shop',
    })
    .returning();
  let read!: ReturnType<typeof protection>;
  await db.transaction(async (tx) => {
    await tx.execute(sql`update purchasing.orders set status='claimed' where id=${order.id}`);
    read = db.transaction((other) => lockProtection(other, 'copy'));
    await tx.execute(sql`select pg_sleep(0.05)`);
  });
  expect(await read).toMatchObject({ status: 'uncertain', orderClaim: true, ordered: false });
  await db.execute(sql`update purchasing.orders set placed_at=now(),status='cancelled' where id=${order.id}`);
  expect(await protection(db, 'copy')).toMatchObject({ status: 'protected', ordered: true, orderClaim: false });
  expect((await protection(db, 'unrelated')).status).toBe('internal');
});
