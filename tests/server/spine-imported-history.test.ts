import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { customers, matchReviews, projects, properties } from '@shared/schema';
import type { Principal } from '../../server/access/permissions';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { importedHistory, importedMaterials } from '../../server/spine/imported-history';
import { db, resetDb } from './helpers';

beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  await resetDb();
});
afterEach(() => { vi.unstubAllEnvs(); resetEnvCache(); });

const viewer: Principal = {
  userId: 'reader', name: 'Reader', email: 'reader@example.test', roleId: 'office', roleName: 'Office',
  isAdmin: false, via: 'session', access: { crm: 'view', proposals: 'view', projects: 'view' },
};
const token = (...scopes: string[]): Principal => ({
  ...viewer, via: 'token', scopes, access: { ...viewer.access, balances: 'view' },
});

async function add(kind: string, id: string, parent: string, fields: object, published = true) {
  const payload = seal({ id, files: ['private'], price: 123456, ...fields });
  await db.execute(sql`insert into proposals.dt_history(kind,source_id,parent_id,number,title,payload,published)
    values(${kind},${id},${parent},${id},'Room',${payload},${published})`);
}

async function fixture() {
  const [customer] = await db.insert(customers).values({ displayName: 'Example', dtoolsId: 'source-client' }).returning();
  const [job] = await db.insert(projects).values({
    name: 'Room', number: 'P-10', customerId: customer.id, dtoolsId: 'source-job',
  }).returning();
  await add('project', 'source-job', 'source-client', {});
  await add('opportunity', 'source-job', 'source-client', {});
  await add('quote', 'Q-10', 'source-job', { version: 1, state: 'Accepted', opportunityId: 'source-job' });
  return { customer, job };
}

describe('job links to published D-Tools history', () => {
  it('keeps acceptance ahead of drafts, separates internal and undecided changes, and never creates operational records', async () => {
    const { job } = await fixture();
    await add('quote', 'Q-1', 'source-job', { version: 2, state: 'Reopened', acceptedDate: '2025-01-01' });
    await add('quote', 'Q-2', 'source-job', { version: 3, state: 'Accepted' }, false);
    await add('change', 'CO-1', 'source-job', { projectId: 'source-job', state: 'Approved', type: 'Internal' });
    await add('change', 'CO-2', 'source-job', { state: 'Pending', isInternal: false });
    await add('change', 'CO-3', 'source-job', { state: 'Accepted', systemState: 'Declined' });
    const result = await importedHistory(db, job.id, viewer);
    expect(result).toMatchObject({
      href: '/proposals/history/project/source-job', needsReview: true,
      quotes: [
        { number: 'Q-10', version: 1, status: 'accepted', href: '/proposals/history/quote/Q-10' },
        { number: 'Q-1', version: 2, status: 'draft' },
      ],
      changes: [
        { id: 'CO-1', status: 'accepted', internal: true, href: '/proposals/history/change/CO-1' },
        { id: 'CO-2', status: 'pending', internal: false },
        { id: 'CO-3', status: 'review', internal: null },
      ],
      invoices: null,
    });
    expect(JSON.stringify(result)).not.toMatch(/private|payload|price|123456|acceptedDate/);
    expect(await importedHistory(db, job.id, viewer)).toEqual(result);
    expect((await db.execute(sql`select 1 from proposals.projects union all select 1 from core.change_orders
      union all select 1 from core.invoices union all select 1 from proposals.job_handoffs`)).rowCount).toBe(0);
  });

  it('excludes cross-job and damaged originals and refuses a different client even for matching project numbers', async () => {
    const { job } = await fixture();
    await add('change', 'CO-1', 'source-job', { projectId: 'elsewhere' });
    await add('quote', 'Q-20', 'source-job', { clientId: 'other-client' });
    await add('quote', 'Q-21', 'source-job', { projectId: 'elsewhere' });
    await add('change', 'CO-2', 'source-job', { state: 'Accepted' });
    await db.execute(sql`update proposals.dt_history set payload='broken' where source_id='CO-2'`);
    expect(await importedHistory(db, job.id, viewer)).toMatchObject({
      needsReview: true, changes: [], quotes: [{ id: 'Q-10' }],
    });
    await db.execute(sql`update proposals.dt_history set parent_id='not-our-client' where kind='project'`);
    expect(await importedHistory(db, job.id, viewer)).toBeNull();
  });

  it('checks local ownership and does not double-count a source version used by a native project', async () => {
    const { job, customer } = await fixture();
    await db.execute(sql`insert into proposals.tenants(id,name,company,created_at,updated_at)
      values ('protech','Example','{}','','')`);
    await db.execute(sql`insert into proposals.clients(id,tenant_id,name,customer_id,rev,created_at,updated_at)
      values ('client','protech','Example',${customer.id},1,'','')`);
    await db.execute(sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at,source,dtools_id)
      values ('opp','protech','client','Room','won',1,'','','dtools','source-job')`);
    await db.execute(sql`insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,
      rev,created_at,updated_at,source,dtools_id) values ('q','protech','opp','DT-Q-10',1,'accepted','','{}',1,'','','dtools','Q-10')`);
    await db.execute(sql`update proposals.dt_history set local_id='opp' where kind='opportunity'`);
    await db.execute(sql`update proposals.dt_history set local_id='q' where kind='quote'`);
    expect((await importedHistory(db, job.id, viewer))?.quotes).toHaveLength(1);
    await db.execute(sql`update proposals.opportunities set deleted_at=now() where id='opp'`);
    expect((await importedHistory(db, job.id, viewer))?.quotes).toHaveLength(0);
    await db.execute(sql`update proposals.opportunities set deleted_at=null where id='opp'`);
    await db.execute(sql`insert into proposals.projects(id,tenant_id,number,name,client_id,opportunity_id,quote_id,status,
      accepted,bom,contract_cents,base_contract_cents,payment_schedule,contract_quote,rev,created_at,updated_at,core_project_id)
      values ('local','protech','P-10','Room','client','opp','q','planning','{}','[]',100,100,'[]','{}',1,'','',${job.id})`);
    expect((await importedHistory(db, job.id, viewer))?.quotes).toHaveLength(0);
  });

  it('scopes archived quotes and invoice reconciliation independently, including read-only tokens', async () => {
    const { job, customer } = await fixture();
    for (const kind of ['account', 'invoice']) {
      const key = kind === 'account' ? 'C-42' : 'I-10';
      const data = { accountNumber: 'C-42', customerId: customer.id, projectNumber: 'P-10',
        invoiceNumber: 'INV-10', amountCents: 22100, paymentLink: 'private' };
      await db.execute(sql`insert into core.dtools_archive(kind,source_key,customer_id,sealed)
        values(${kind},${key},${customer.id},${seal({ kind, key, data })})`);
    }
    expect(await importedHistory(db, job.id)).toBeNull();
    expect(await importedHistory(db, job.id, { ...viewer, via: 'device' })).toBeNull();
    expect(await importedHistory(db, job.id, token('crm:read'))).toBeNull();
    expect(await importedHistory(db, job.id, token('proposals:read', 'balances:read'))).toBeNull();
    expect(await importedHistory(db, job.id, token('crm:read', 'proposals:read'))).toMatchObject({
      quotes: [{ status: 'accepted' }], invoices: null,
    });
    const finance = await importedHistory(db, job.id, token('crm:read', 'balances:read'));
    expect(finance).toMatchObject({
      quotes: [], href: null,
      invoices: { total: 1, unmatched: 1, possibleDuplicate: 0, needsReconciliation: true },
    });
    expect(JSON.stringify(finance)).not.toMatch(/private|amount|22100|INV-10|Q-10/);
  });

  it('offers only exact unlinked lists for review, respecting site mismatches, closures and manual dismissals', async () => {
    const { job, customer } = await fixture();
    await db.insert(properties).values({ customerId: customer.id, address1: '10 Example St' });
    await db.execute(sql`insert into projects.projects(id,name,dtools_project_id,dtools_project_number,client_name,status) values
      ('one','Room','source-job','P-10','Example','Completed'),('other','Room','elsewhere','P-10','Example','Active')`);
    expect(await importedMaterials(db, job.id, token('crm:read'))).toEqual([]);
    expect(await importedMaterials(db, job.id, token('crm:read', 'projects:read'))).toEqual([
      { id: 'one', name: 'Room', status: 'Completed' },
    ]);
    await db.execute(sql`update projects.projects set site_address='11 Example St' where id='one'`);
    expect(await importedMaterials(db, job.id, viewer)).toEqual([]);
    await db.execute(sql`update projects.projects set site_address='10 Example St' where id='one'`);
    await db.insert(matchReviews).values({
      source: 'job-link:projects', sourceRef: 'one', label: 'Room', status: 'dismissed', reason: 'manual', outcome: 'unlinked',
    });
    expect(await importedMaterials(db, job.id, viewer)).toEqual([]);
    expect((await db.execute(sql`select 1 from projects.projects where core_project_id is not null`)).rowCount).toBe(0);
  });
});
