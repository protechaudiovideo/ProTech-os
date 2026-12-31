import { beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { customers, projects } from '@shared/schema';
import { items, projects as lists } from '@shared/schema/projects';
import { draftRequests } from '@shared/schema/rackbuilder';
import { retryRackDrafts } from '../../server/rackbuilder/lib/acceptance';
import { getRack, racksForJob } from '../../server/rackbuilder/lib/racks';
import { createUser, db, loggedIn, resetDb } from './helpers';

async function addList(jobId: string) {
  const [list] = await db.insert(lists).values({ name: 'Materials', coreProjectId: jobId }).returning();
  await db.insert(items).values({ projectId: list!.id, itemName: 'Araknis router', modelPartSku: 'AN-220-RT', qtyRequired: 1 });
}

async function fixture(stage?: string) {
  const [customer] = await db.insert(customers).values({ displayName: 'Customer' }).returning();
  const [job] = await db.insert(projects).values({
    customerId: customer!.id, name: 'Media room', dtoolsStage: stage, status: 'active',
  }).returning();
  const id = job!.id;
  const base = '/api/lifecycle/jobs/' + id;
  const email = 'pm@rack.test';
  await createUser({ role: 'project_manager', email });
  const agent = await loggedIn(email);
  return {
    id, base, agent,
    confirm: () => agent.post(base + '/stages/accepted/confirm').send({}).expect(200),
    move: (stage: string) => agent.put(base + '/project-stage').send({ stage }).expect(200),
    requests: () => db.select().from(draftRequests).where(eq(draftRequests.jobId, id)),
    retry: async () => {
      await db.update(draftRequests).set({ nextAttemptAt: sql`now()` }).where(eq(draftRequests.jobId, id));
      await retryRackDrafts();
    },
  };
}

describe('Rack Builder and live job lifecycle changes', () => {
  beforeEach(async () => { await resetDb(); });

  it('creates one layout when Accepted is confirmed, even if the project stage follows', async () => {
    const f = await fixture();
    await addList(f.id);
    await f.confirm();
    expect(await racksForJob(f.id)).toHaveLength(1);
    await f.confirm();
    await f.move('Deposit Paid');
    expect(await f.requests()).toHaveLength(1);
    expect(await racksForJob(f.id)).toHaveLength(1);
  });

  it('builds the sold mounts as shared rack units on acceptance, with no extra shelf or duplicate load', async () => {
    const f = await fixture();
    const [list] = await db.insert(lists).values({ name: 'AV equipment', coreProjectId: f.id }).returning();
    const rows = [
      ['Control4', 'Control4 CORE 3 Controller', 'C4-CORE3'],
      ['Sonos', 'Sonos Amp Rack Mount', null],
      ['Sonos', 'Sonos Amp', 'Sonos-Amp'],
      ['Sonos', 'Sonos Amp Multi 2U Rack Mount | Black', '4S-RKMTAWW1BLK'],
      ['Sonos', 'Sonos Amp Multi', '4S-AMPLTIUS1BLK'],
      ['WattBox', 'Power conditioner', 'WB-800-IPVM-12'],
      ['Araknis Networks', '620-Series L3 Managed Multi-Gigabit PoE++ Switch (24-Port)', null],
      ['Elite Core Audio', 'Elite Core Audio 1U Custom Panel', 'RP1U-BLANK-CE'],
      ['Strong', 'Strong FS Series Rack System | 27U', 'SR-FS-SYSTEM-DC-27U'],
    ] as const;
    await db.insert(items).values(rows.map(([brand, itemName, modelPartSku]) =>
      ({ projectId: list!.id, brand, itemName, modelPartSku, qtyRequired: 1, itemType: 'Equipment' })));
    await f.confirm();
    const [saved] = await racksForJob(f.id);
    const view = await getRack(saved!.id);
    expect(view.checks[0]?.ok).toBe(true);
    expect(view.doc.rack.heightU).toBe(27);
    const at = (model: string) => view.doc.devices.find(p => p.modelId === view.specs.find(d => d.model === model)?.id);
    expect(at('CORE 3')).toBeDefined();
    expect(at('CORE 3')?.shelfId).toBeUndefined();
    expect(at('Amp')).toMatchObject({ side: 'right', shelfId: at('Sonos Amp Rack Mount')!.id });
    expect(at('Amp Multi')).toMatchObject({ shelfId: at('Amp Multi Rack Mount')!.id });
    expect(view.doc.devices.filter(d => /Branded panel/i.test(d.name))).toHaveLength(1);
    expect(view.doc.devices.some(d => /Strong.*SHELF/i.test(d.name))).toBe(false);
    expect(view.wiring.panels).toHaveLength(2);
    expect(view.wiring.warnings.filter(w => /not placed|illustration pending/i.test(w))).toEqual([]);
  });

  it('waits for a linked list after entering the active project pipeline', async () => {
    const f = await fixture('Proposal');
    await f.move('Deposit Paid');
    expect((await f.requests())[0]?.finishedAt).toBeNull();
    await addList(f.id);
    await f.retry();
    expect(await racksForJob(f.id)).toHaveLength(1);
  });

  it('cancels an unconfirmed request and allows a fresh acceptance later', async () => {
    const f = await fixture();
    await f.confirm();
    await f.agent.delete(f.base + '/stages/accepted').expect(200);
    await addList(f.id);
    await f.retry();
    expect(await racksForJob(f.id)).toHaveLength(0);
    await f.confirm();
    expect(await racksForJob(f.id)).toHaveLength(1);
  });

  it('checks for completion again when retrying a pending draft', async () => {
    const f = await fixture();
    await f.move('Deposit Paid');
    await db.update(projects).set({ status: 'completed', completedAt: new Date() }).where(eq(projects.id, f.id));
    await addList(f.id);
    await f.retry();
    expect(await racksForJob(f.id)).toHaveLength(0);
  });

  it('never backfills an already active project when it is read or moves forward', async () => {
    const f = await fixture('Project Scheduled');
    await addList(f.id);
    await f.agent.get(f.base).expect(200);
    await f.move('Installation');
    await f.confirm();
    await f.retry();
    expect(await f.requests()).toHaveLength(0);
    expect(await racksForJob(f.id)).toHaveLength(0);
  });
});
