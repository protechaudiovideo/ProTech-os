// The seams between Purchasing and the job lifecycle, wired at merge (plan 5.4/5.5/5.6, D-42):
// a daily report's "to order" line becomes a Purchasing request (asked once), and "deposit cleared" is one flag.
import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { customers, jobLifecycle, lifecyclePurchaseRequests, projects as coreProjects, purchaseRequests } from '@shared/schema';
import * as P from '@shared/schema/projects';
import { createPurchaseRequest as lifecycleRequest } from '../../server/lifecycle/purchasing-hooks';
import { isDepositCleared } from '../../server/purchasing/requests';
import { db, resetDb } from './helpers';

async function job(withList = true) {
  const [c] = await db.insert(customers).values({ displayName: 'Emil Smith' }).returning();
  const [core] = await db.insert(coreProjects).values({ customerId: c!.id, name: 'Kitchen', number: 'P-68', dtoolsId: 'dt-68' }).returning();
  const list = withList ? (await db.insert(P.projects).values({ name: 'Smith materials', coreProjectId: core!.id, clientName: 'Emil Smith' }).returning())[0]! : null;
  return { core: core!, list };
}

const mike = { userId: null, name: 'Mike', fieldOnly: false };

beforeEach(() => resetDb());

describe('daily report "to order" → Purchasing', () => {
  it('becomes a Purchasing request on the job materials list, once', async () => {
    const { core, list } = await job();
    const input = { jobId: core.id, description: 'Gaff tape', quantity: 2, source: 'daily_report', sourceRef: 'r1:1', requestedBy: mike };
    const first = await lifecycleRequest(db, input);
    expect(first).toMatchObject({ system: 'purchasing', deduped: false, status: 'requested' });
    const reqs = await db.select().from(purchaseRequests).where(eq(purchaseRequests.projectId, list!.id));
    expect(reqs.map((r) => [r.itemName, r.quantity, r.status, r.source])).toEqual([['Gaff tape', 2, 'open', 'daily_report']]);
    const [stored] = await db.select().from(lifecyclePurchaseRequests);
    expect(stored!.externalRef).toBe(reqs[0]!.id);
    expect((await lifecycleRequest(db, input)).deduped).toBe(true);
    expect(await db.$count(purchaseRequests)).toBe(1);
  });

  it("a technician's line arrives as a flag for Mike or Ben", async () => {
    const { core } = await job();
    await lifecycleRequest(db, { jobId: core.id, description: 'Bond Bridge', quantity: 1, source: 'my_day', requestedBy: { userId: null, name: 'Jules', fieldOnly: true } });
    const [r] = await db.select().from(purchaseRequests);
    expect(r!.status).toBe('flagged');
  });

  it('stays on the job until it has a materials list', async () => {
    const { core } = await job(false);
    const res = await lifecycleRequest(db, { jobId: core.id, description: 'Gaff tape', quantity: 1, source: 'daily_report', requestedBy: mike });
    expect(res.system).toBe('lifecycle');
    expect(await db.$count(purchaseRequests)).toBe(0);
  });
});

describe('deposit cleared is one flag', () => {
  it('a person confirming the stage on the job page clears the Purchasing gate', async () => {
    const { core, list } = await job();
    expect(await isDepositCleared(db, { projectId: list!.id })).toBe(false);
    await db.insert(jobLifecycle).values({ jobId: core.id, stageConfirmations: { deposit_cleared: { at: new Date().toISOString(), byId: null, byName: 'Ben' } } });
    expect(await isDepositCleared(db, { projectId: list!.id })).toBe(true);
    expect(await isDepositCleared(db, { coreProjectId: core.id })).toBe(true);
  });
});
