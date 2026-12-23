import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { customers, jobFlags, projects as jobs, properties } from '@shared/schema';
import { jobLifecycle } from '@shared/schema/lifecycle';
import { items, projects as lists } from '@shared/schema/projects';
import { draftRequests } from '@shared/schema/rackbuilder';
import { computeLifecycle } from '../../server/lifecycle/stages';
import { jobOr404 } from '../../server/lifecycle/store';
import { lifecycleRackEvent, retryRackDrafts } from '../../server/rackbuilder/lib/acceptance';
import { racksForJob } from '../../server/rackbuilder/lib/racks';
import { projectDirectory, syncProjectDirectory } from '../../server/timeclock/project-directory';
import { db, resetDb } from './helpers';

beforeEach(resetDb);

async function fixture(origin: 'standalone' | 'current job' | 'other job', flag: 'accepted' | 'deposit') {
  const [client] = await db.insert(customers).values({ displayName: 'Test household' }).returning();
  const [site] = await db
    .insert(properties)
    .values({
      customerId: client!.id,
      address1: '12 Oak Street',
      city: 'Bryn Mawr',
      state: 'PA',
      postalCode: '19010',
    })
    .returning();
  const base = { customerId: client!.id, propertyId: site!.id, status: 'active', dtoolsStage: 'Discovery' };
  const [current, other] = await db
    .insert(jobs)
    .values([
      { ...base, name: 'Media room' },
      { ...base, name: 'Kitchen' },
    ])
    .returning();
  const id = current!.id;
  const coreProjectId = origin === 'standalone' ? null : origin === 'current job' ? id : other!.id;
  const [list] = await db.insert(lists).values({ name: 'Materials', coreProjectId }).returning();
  const projectId = list!.id;
  await db
    .insert(items)
    .values({ projectId, itemName: 'Araknis router', modelPartSku: 'AN-220-RT', qtyRequired: 1 });
  // Use the real Purchasing trigger, including its original job ID and retry queue.
  await db.insert(jobFlags).values({
    projectId,
    coreProjectId,
    ...(flag === 'accepted' ? { acceptedAt: new Date() } : { depositClearedAt: new Date() }),
  });
  return {
    id,
    attach: () => db.update(lists).set({ coreProjectId: id }).where(eq(lists.id, projectId)),
    retry: async () => {
      await db
        .update(draftRequests)
        .set({ nextAttemptAt: sql`now()` })
        .where(eq(draftRequests.listId, projectId));
      await retryRackDrafts();
    },
  };
}

describe('Manual Purchasing confirmations belong to the job at confirmation', () => {
  for (const origin of ['standalone', 'other job', 'current job'] as const) {
    it('checks the original job before offering a Discovery job in Time Clock (' + origin + ')', async () => {
      const f = await fixture(origin, 'accepted');
      if (origin !== 'current job') await f.attach();
      await syncProjectDirectory();
      const selectable = (await projectDirectory(false)).some((row) => row.coreProjectId === f.id);
      expect(selectable).toBe(origin === 'current job');
    });

    it('checks the original job for the deposit stage, even for the same customer (' + origin + ')', async () => {
      const f = await fixture(origin, 'deposit');
      if (origin !== 'current job') await f.attach();
      const view = await computeLifecycle(db, f.id);
      expect(view.stages.find((stage) => stage.key === 'deposit_cleared')?.done).toBe(origin === 'current job');
    });
  }

  it.each([false, true])(
    'does not create a rack from a standalone acceptance after attachment (retried before linking %s)',
    async (retried) => {
      const f = await fixture('standalone', 'accepted');
      if (retried) await f.retry();
      await f.attach();
      await f.retry();
      expect(await racksForJob(f.id)).toHaveLength(0);
    },
  );

  it('creates just one rack when the manual acceptance was for this job', async () => {
    const f = await fixture('current job', 'accepted');
    await f.retry();
    await f.retry();
    expect(await racksForJob(f.id)).toHaveLength(1);
  });

  it('still honors a fresh lifecycle acceptance after attaching a standalone list', async () => {
    const f = await fixture('standalone', 'accepted');
    await f.attach();
    const before = await jobOr404(db, f.id);
    await db.insert(jobLifecycle).values({
      jobId: f.id,
      stageConfirmations: { accepted: { at: new Date().toISOString(), byId: null, byName: 'Manager' } },
    });
    await lifecycleRackEvent(before, 'confirm');
    expect(await racksForJob(f.id)).toHaveLength(1);
  });
});
