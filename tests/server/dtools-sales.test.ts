import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { customers, invoiceMilestones, projects, purchaseRequests } from '@shared/schema';
import { db, resetDb } from './helpers';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { applySale } from '../../server/dtools/sales';
import { decode, type Row } from '../../server/proposals/os/history-snapshot';

const opportunity = { id: 'op-1', clientId: 'c1', name: 'Theater', number: 'O-1', stage: 'Quoting', price: 400 };
const quote = { id: 'q1', name: 'Theater', opportunityId: 'op-1', number: 'Q-11', state: 'Sent', price: 400.12,
  version: 1, items: [{ id: 3, name: 'TV', type: 'Product', quantity: 1, unitPrice: 400 }] };
const submit = (changes: object = {}) => applySale(db, 'opportunity', { ...opportunity, ...changes }, 'c1');
const quoteSync = (changes: object = {}) => applySale(db, 'quote', { ...quote, ...changes }, 'op-1');
const native = async () => (await db.execute(sql`select * from proposals.opportunities where dtools_id='op-1'`)).rows[0];
const quotes = async () => (await db.execute(sql`select id,number,version::int,status,content,total_cents::int amount from proposals.quotes order by version`)).rows;
const snapshot = async (kind: string) => (await db.execute<Row>(sql`select * from proposals.dt_history where kind=${kind}`)).rows[0]!;
const revision = async () => (await db.execute(sql`select revision::int rev from proposals.tenants where id='protech'`)).rows[0]!.rev;

beforeEach(async () => {
  await resetDb();
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  await db.insert(customers).values({ displayName: 'Demo', dtoolsId: 'c1' });
  await db.execute(sql`insert into proposals.tenants(id,name,company,revision,created_at,updated_at)
    values ('protech','Test','{}',9,'2026-01-01','2026-01-01')`);
  await db.execute(sql`insert into proposals.dt_history(kind,source_id,title,payload,published)
    values ('client','c1','Demo',${seal({ id: 'c1' })},true)`);
});
afterEach(() => { vi.unstubAllEnvs(); resetEnvCache(); });

describe('D-Tools ongoing sales refresh', () => {
  it('keeps deleted sales out of the workspace while recording new source versions and decisions', async () => {
    await submit();
    await quoteSync();
    await db.execute(sql`update proposals.opportunities set deleted_at=now() where dtools_id='op-1'`);
    const before = await native();
    const versions = await quotes();
    expect(await submit()).toBe('unchanged');
    expect(await quoteSync()).toBe('unchanged');
    expect(await submit({ name: 'New remote name', stage: 'Revisions' })).toBe('updated');
    expect(decode(await snapshot('opportunity')).name).toBe('New remote name');
    expect(await quoteSync({ price: 250 })).toBe('updated');
    expect(decode(await snapshot('quote')).price).toBe(250);
    expect(await submit({ stage: 'Won' })).toBe('review');
    expect(await quoteSync({ state: 'Accepted' })).toBe('review');
    expect(decode(await snapshot('opportunity')).stage).toBe('Won');
    expect(decode(await snapshot('quote')).state).toBe('Accepted');
    expect((await snapshot('opportunity')).local_id).toBe(before!.id);
    expect((await snapshot('quote')).local_id).toBe(versions[0]!.id);
    const newVersion = { id: 'q2', version: 2, state: 'Draft' };
    expect(await quoteSync(newVersion)).toBe('updated');
    expect(await quoteSync(newVersion)).toBe('unchanged');
    expect(await quoteSync({ ...newVersion, state: 'Accepted' })).toBe('review');
    const sourceOnly = (await db.execute<Row>(sql`select * from proposals.dt_history where kind='quote' and source_id='q2'`)).rows[0]!;
    expect(sourceOnly.local_id).toBeNull();
    expect(decode(sourceOnly).state).toBe('Accepted');
    expect(await native()).toEqual(before);
    expect(await quotes()).toEqual(versions);
    expect((await db.execute(sql`select id from proposals.opportunities`)).rows).toHaveLength(1);
  });

  it('does not let a deleted native duplicate block a different D-Tools ID', async () => {
    await submit();
    await db.execute(sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
      select 'op_local','protech',client_id,'Network','new',1,'2026-01-01','2026-01-01' from proposals.opportunities`);
    const other = { id: 'op-2', name: 'Network' };
    expect(await submit(other)).toBe('review');
    await db.execute(sql`update proposals.opportunities set deleted_at=now() where id='op_local'`);
    expect(await submit(other)).toBe('created');
    expect(await submit(other)).toBe('unchanged');
    expect(await applySale(db, 'quote', { ...quote, opportunityId: 'op-2' }, 'op-2')).toBe('created');
  });

  it('mirrors stages, decisions, reopens and exact amounts without creating jobs or charges', async () => {
    expect(await Promise.all([submit(), submit()])).toEqual(expect.arrayContaining(['created', 'unchanged']));
    const old = await native();
    expect(old?.stage).toBe('estimating');
    expect((await snapshot('client')).local_id).toBe(old?.client_id);
    expect(await quoteSync()).toBe('created');
    const [original] = await quotes();
    expect(original).toMatchObject({ status: 'presented', amount: 40012 });
    const first = await snapshot('quote');
    expect(first.payload).not.toContain('Theater');
    expect(decode(first)).toEqual(quote);
    expect(first.local_id).toBe(original!.id);
    expect(await quoteSync()).toBe('unchanged');
    expect((await snapshot('quote')).payload).toBe(first.payload);
    expect(await revision()).toBe(11);

    expect(await submit({ stage: 'Won', name: 'Media', price: 600 })).toBe('updated');
    expect(await quoteSync({ state: 'Accepted', price: 600 })).toBe('updated');
    expect(await native()).toMatchObject({ stage: 'won', name: 'Media', budget_cents: '60000' });
    expect(await quotes()).toEqual([expect.objectContaining({ id: original!.id, status: 'accepted', amount: 60000 })]);
    expect(await submit({ stage: 'Lost' })).toBe('updated');
    expect(await quoteSync({ state: 'Declined' })).toBe('updated');
    expect((await native())?.stage).toBe('lost');
    expect((await quotes())[0]?.status).toBe('declined');
    expect(await submit({ stage: 'Revisions' })).toBe('updated');
    expect(await quoteSync({ state: 'Draft', acceptedDate: '2026-01-01' })).toBe('updated');
    expect((await native())?.stage).toBe('revisions');
    expect((await quotes())[0]?.status).toBe('open');
    expect(decode(await snapshot('quote')).state).toBe('Draft');
    expect((await db.select().from(projects))).toHaveLength(0);
    expect((await db.select().from(invoiceMilestones))).toHaveLength(0);
    expect((await db.select().from(purchaseRequests))).toHaveLength(0);
    expect((await db.execute(sql`select id from proposals.projects`)).rows).toHaveLength(0);
  });

  it('does not overwrite native edits, close active native drafts or renumber other versions', async () => {
    await submit();
    await quoteSync();
    await quoteSync({ id: 'q2', version: 2 });
    expect((await quotes()).map(q => q.number)).toEqual(['DT-Q-11','DT-Q-11-v2']);
    await db.execute(sql`update proposals.opportunities set name='Local name',notes='Local notes',budget_cents=4300`);
    await db.execute(sql`insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
      select 'qt_local','protech',id,'Q-1',3,'open','','{"title":"Different"}',1,'2026-01-01','2026-01-01' from proposals.opportunities`);
    const local = (await quotes())[2];
    expect(await submit({ stage: 'Won', name: 'New remote name', price: 200 })).toBe('review');
    expect(await native()).toMatchObject({ name: 'Local name', notes: 'Local notes', budget_cents: '4300', stage: 'estimating' });
    expect(decode(await snapshot('opportunity')).stage).toBe('Won');
    expect(await quoteSync({ state: 'Accepted' })).toBe('updated');
    expect((await quotes())[2]).toEqual(local);
    expect(await quoteSync({ id: 'q3', version: 3 })).toBe('created');
    expect((await quotes()).map(q => q.version)).toEqual([1,2,3,4]);
  });

  it('archives unresolved owners without joining by name and rejects stale, moved or partial data', async () => {
    expect(await applySale(db, 'opportunity', { ...opportunity, clientName: 'Demo', clientId: 'missing' }, 'missing')).toBe('review');
    expect(await native()).toBeUndefined();
    expect((await snapshot('opportunity')).local_id).toBeNull();
    expect(await quoteSync()).toBe('review');
    expect(await quotes()).toHaveLength(0);
    expect((await snapshot('quote')).local_id).toBeNull();
    expect(await submit()).toBe('review');
    expect(await applySale(db, 'opportunity', { ...opportunity, id: 'op-2' }, 'c1')).toBe('created');
    const data = { ...quote, id: 'q2', opportunityId: 'op-2', modifiedDate: '2026-12-23' };
    expect(await applySale(db, 'quote', data, 'op-2')).toBe('created');
    const rev = await revision();
    expect(await applySale(db, 'quote', { ...data, opportunityId: 'op-1' }, 'op-1')).toBe('review');
    expect(await applySale(db, 'quote', data, 'op-1')).toBe('review');
    expect(await applySale(db, 'quote', { ...data, modifiedDate: '2026-12-01' }, 'op-2')).toBe('review');
    expect(await applySale(db, 'quote', { ...data, items: [{}] }, 'op-2')).toBe('review');
    expect(await applySale(db, 'quote', { ...data, items: undefined }, 'op-2')).toBe('review');
    expect(await revision()).toBe(rev);
  });

  it('retains custom names and prices and separates the opportunity decision from the quote decision', async () => {
    await submit({ stage: 'Accepted', modifiedDate: '2026-12-20' });
    await quoteSync({ state: 'Declined' });
    await db.execute(sql`update proposals.opportunities set name='Custom name',notes='keep',budget_cents=25245`);
    expect(await submit({ stage: 'Quoting', modifiedDate: '2026-12-20', price: 1200 })).toBe('updated');
    expect(await native()).toMatchObject({ stage: 'estimating', name: 'Custom name', notes: 'keep', budget_cents: '25245' });
    expect((await quotes())[0]?.status).toBe('declined');
    expect(await quoteSync({ state: 'Accepted', price: 0 })).toBe('updated');
    expect((await quotes())[0]).toMatchObject({ status: 'accepted', amount: 0 });
    expect((await native())?.stage).toBe('estimating');
    expect(await quoteSync({ state: 'Sent', acceptedDate: '2026-12-17' })).toBe('updated');
    expect((await quotes())[0]?.status).toBe('presented');
  });

  it('never republishes a partial transfer, reassigns linked originals, or overwrites protected quotes', async () => {
    await submit();
    await quoteSync();
    const original = await snapshot('quote');
    const rev = await revision();
    expect(await quoteSync({ clientId: 'other' })).toBe('review');
    expect(await quoteSync({ items: [quote.items[0], quote.items[0]] })).toBe('review');
    await db.execute(sql`update proposals.quotes set acceptance_snapshot='{}'`);
    expect(await quoteSync({ state: 'Accepted', price: 1400 })).toBe('review');
    expect(await snapshot('quote')).toEqual(original);
    expect((await quotes())[0]).toMatchObject({ status: 'presented', amount: 40012 });
    await db.execute(sql`update proposals.dt_history set published=false where kind='opportunity'`);
    expect(await submit({ stage: 'Lost' })).toBe('review');
    expect(await revision()).toBe(rev);
  });
});
