// Historical status-based deductions still support idempotent reverts. These
// fixtures represent ledger rows created before Projects took over staging.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { db } from '../../../server/inventory/db';
import { projectsReceiver } from '../../../server/inventory';
import { deliverInventoryDeduction } from '../../../server/projects/inventory-deduction-worker';
import { featureSettings, inventoryDeductionOutbox as outbox } from '@shared/schema/projects';
import { items, folders, locations, auditLogs, projectInventoryDeductions as deductions, projectDeductionFlags as flags } from '@shared/schema/inventory';
import { botUser, Exclusions, fingerprint, inventoryTables, receiver, resetInventory, tool } from './support';

const run = `zz-restore-${randomUUID()}`;
const short = run.slice(-8);
const originalMode = process.env.PROJECT_DEDUCTION_REVERT_MODE;
const ex = new Exclusions();
let tableNames: string[] = [];
let baseline: Record<string, { count: number; digest: string }> = {};
let folderId = '';
let viewerToken = '';

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function call(body: object) {
  const response = await receiver('/api/integrations/projects/deduct', body);
  expect(response.status, 'receiver returns 200').toBe(200);
  return response.json();
}
async function fixture(label: string) {
  const [item] = await db.insert(items).values({ folderId, name: `TEST Restore ${label} ${short}`, category: 'equipment', quantity: 10 }).returning();
  ex.track('items', item!.id);
  const projectItemId = `${run}-${label}`;
  for (const table of ['project_inventory_deductions', 'project_deduction_flags', 'project_item_inventory_links']) ex.track(table, projectItemId, 'project_item_id');
  return {
    item: item!,
    body: {
      projectItemId, projectId: run, projectName: `ZZ TEST Restore ${short}`, itemName: item!.name,
      eventId: `${projectItemId}-deduct-1`, quantity: 2, fromStatus: 'Inventory', toStatus: 'Van',
      actorName: 'ZZ TEST Restore Integration',
    } as Record<string, any>,
  };
}
async function seedHistorical(f: Fixture, deductCycle = 1) {
  await db.update(items).set({ quantity: 8 }).where(eq(items.id, f.item.id));
  await db.insert(deductions).values({
    projectItemId: f.body.projectItemId, projectId: run, projectName: f.body.projectName, itemName: f.item.name,
    inventoryItemId: f.item.id, fromStatus: 'Inventory', toStatus: 'Van', requestedQty: 2, deductCycle,
    qtyBefore: 10, qtyAfter: 8, result: 'applied', attempts: 1,
  });
}
const qty = async (id: string) => (await db.select().from(items).where(eq(items.id, id)))[0]?.quantity ?? null;
const revert = (f: Fixture, label: string) => ({
  ...f.body, quantity: undefined, eventKind: 'revert', fromStatus: 'Installed', toStatus: 'Inventory', eventId: `${f.body.projectItemId}-${label}`,
});
async function scenario(title: string, f: Fixture, expected: number | null) {
  expect(await qty(f.item.id), `${title}: expected quantity ${expected}`).toBe(expected);
}
async function mode(expected: string) {
  const listed = await tool(viewerToken, 'list_project_deductions', { query: { projectId: run } });
  expect(listed.revertMode, 'MCP exposes current mode, not a startup-cached value').toBe(expected);
}
async function audits(projectItemId: string, action: string) {
  return db.select().from(auditLogs).where(sql`${auditLogs.afterValues}->>'projectItemId' = ${projectItemId} AND ${auditLogs.action} = ${action}`);
}

beforeAll(async () => {
  await resetInventory();
  viewerToken = (await botUser('viewer', `ZZ TEST Restore Viewer ${short}`)).token;
  tableNames = await inventoryTables();
  baseline = Object.fromEntries(await Promise.all(tableNames.map(async (t) => [t, await fingerprint(t)])));
  const [location] = await db.insert(locations).values({ name: `ZZ TEST Restore ${short}`, type: 'warehouse', slug: `${run}-location` }).returning();
  ex.track('locations', location!.id);
  const [folder] = await db.insert(folders).values({ name: `ZZ TEST Restore ${short}`, slug: `${run}-folder`, locationId: location!.id }).returning();
  ex.track('folders', folder!.id);
  folderId = folder!.id;
});

afterAll(() => {
  if (originalMode === undefined) delete process.env.PROJECT_DEDUCTION_REVERT_MODE;
  else process.env.PROJECT_DEDUCTION_REVERT_MODE = originalMode;
});

describe('Projects deduction restores (project-deduction-restores)', () => {
  it('reads the revert mode live: unset and misspelled mean flag', async () => {
    delete process.env.PROJECT_DEDUCTION_REVERT_MODE;
    await mode('flag');
    process.env.PROJECT_DEDUCTION_REVERT_MODE = 'misspelled';
    await mode('flag');
    process.env.PROJECT_DEDUCTION_REVERT_MODE = 'restore';
    await mode('restore');
  });

  it('never restores, flags or deducts a staged line on delayed status deliveries', async () => {
    const f = await fixture('staged');
    const [stage] = await db.insert(deductions).values({
      projectItemId: f.body.projectItemId, projectId: run, projectName: f.body.projectName, itemName: f.item.name,
      inventoryItemId: f.item.id, fromStatus: 'Inventory', toStatus: 'Staged', requestedQty: 2,
      qtyBefore: 12, qtyAfter: 10, result: 'applied', attempts: 1,
    }).returning();
    for (const mode of ['flag', 'restore']) {
      process.env.PROJECT_DEDUCTION_REVERT_MODE = mode;
      const receipts = await Promise.all([
        call(revert(f, 'van-return')), call(revert(f, 'installed-return')),
        call(f.body), call({ ...f.body, deductCycle: 2, quantity: 8 }),
      ]);
      for (const receipt of receipts) expect(receipt).toMatchObject({
        result: 'already_processed', ledger: { id: stage!.id, toStatus: 'Staged', restoredAt: null },
      });
    }
    // Exercise the real worker and private receiver together. Stale pending
    // departures and returns must both drain, even in restore mode.
    await db.insert(featureSettings).values([
      { id: 'inventory_app', enabled: true }, { id: 'inventory_webhook', enabled: true },
    ]).onConflictDoUpdate({ target: featureSettings.id, set: { enabled: true } });
    for (const eventKind of ['deduct', 'revert'] as const) {
      const payload = eventKind === 'deduct' ? f.body : revert(f, 'worker');
      await db.insert(outbox).values({
        projectItemId: f.body.projectItemId, projectId: run, eventKind, payload,
        fromStatus: payload.fromStatus, toStatus: payload.toStatus, nextAttemptAt: new Date(0),
      });
    }
    const options = await projectsReceiver();
    await Promise.all([deliverInventoryDeduction(options), deliverInventoryDeduction(options)]);
    const drained = await db.select().from(outbox).where(eq(outbox.projectItemId, f.body.projectItemId));
    expect(drained).toHaveLength(2);
    for (const row of drained) expect(row).toMatchObject({ result: 'already_processed', attempts: 1, deliveredAt: expect.any(Date) });
    expect(await qty(f.item.id)).toBe(10);
    expect(await db.select().from(deductions).where(eq(deductions.projectItemId, f.body.projectItemId))).toEqual([stage]);
    expect(await db.select().from(flags).where(eq(flags.projectItemId, f.body.projectItemId))).toHaveLength(0);
    expect(await audits(f.body.projectItemId, 'project_deduction_restore')).toHaveLength(0);
  });

  it('restores historical cycles once, without authorizing a new deduction cycle', async () => {
    const a = await fixture('main');
    await seedHistorical(a);
    let r = await call(a.body);
    expect(r.result).toBe('already_processed');
    await scenario('Replaying a historical row is safe', a, 8);
    const aRevert1 = revert(a, 'revert-1');
    r = await call(aRevert1);
    expect(r.result === 'restored' && r.deductCycle === 1 && r.ledger.restoredQty === 2 &&
      !!r.ledger.restoredAt && !!r.ledger.restoreAuditId && r.ledger.restoreEventId === aRevert1.eventId,
    'restoration records all required fields').toBe(true);
    expect((await audits(a.body.projectItemId, 'project_deduction_restore')).length, 'one restore audit').toBe(1);
    await scenario('Revert restores cycle 1', a, 10);
    r = await call(aRevert1);
    expect(r.result, 'same-event replay is a no-op').toBe('restored_already');
    await scenario('Same revert replay', a, 10);
    const aOther = revert(a, 'other-event-after-restored');
    r = await call(aOther);
    expect(r.result, 'different event after restore is a no-op').toBe('restored_already');
    await scenario('Different revert after already restored', a, 10);

    const cycle2 = { ...a.body, deductCycle: 2, eventId: `${run}-main-deduct-2` };
    const cycle2Batch = await Promise.all(Array.from({ length: 5 }, () => call(cycle2)));
    expect(cycle2Batch.every(x => x.result === 'already_processed' && x.ledger.deductCycle === 1)).toBe(true);
    await scenario('Rejected next-cycle requests do not consume the returned stock', a, 10);
    await seedHistorical(a, 2);
    r = await call({ ...cycle2, quantity: 9 });
    expect(r.result === 'already_processed' && r.ledger.requestedQty === 2, 'cycle 2 replay cannot change canonical quantity').toBe(true);
    await scenario('Cycle 2 replay with changed quantity', a, 8);
    const cycle2Replays = await Promise.all(Array.from({ length: 5 }, () => call(cycle2)));
    expect(cycle2Replays.every((x) => x.result === 'already_processed'), 'five concurrent cycle 2 replays all no-op').toBe(true);
    await scenario('Five concurrent cycle 2 replays', a, 8);
    r = await call(aRevert1);
    expect(r.result === 'restored_already' && r.deductCycle === 1, 'old primary event never restores a newer cycle').toBe(true);
    await scenario('Old cycle 1 event replay while cycle 2 active', a, 8);
    r = await call(aOther);
    expect(r.result === 'restored_already' && r.deductCycle === 1, 'old no-op event receipt never restores a newer cycle').toBe(true);
    await scenario('Old no-op receipt replay while cycle 2 active', a, 8);
    r = await call(revert(a, 'revert-2'));
    expect(r.result === 'restored' && r.deductCycle === 2, 'new event restores latest cycle 2').toBe(true);
    await scenario('Restore cycle 2', a, 10);
  });

  it('concurrent identical and different reverts restore once; cycle rules in flag and restore mode', async () => {
    for (const different of [false, true]) {
      const f = await fixture(different ? 'different-events' : 'same-event');
      await seedHistorical(f);
      const deliveries = Array.from({ length: 5 }, (_, i) => revert(f, different ? `concurrent-${i}` : 'concurrent'));
      const batch = await Promise.all(deliveries.map(call));
      expect(batch.filter((x) => x.result === 'restored').length === 1 &&
        batch.filter((x) => x.result === 'restored_already').length === 4 &&
        new Set(batch.map((x) => x.ledger.id)).size === 1, 'concurrent revert events restore exactly once').toBe(true);
      expect((await audits(f.body.projectItemId, 'project_deduction_restore')).length, 'one audit under concurrent restoration').toBe(1);
      await scenario(different ? 'Five concurrent different reverts: one restore' : 'Five concurrent identical reverts: one restore', f, 10);
      if (different) {
        await seedHistorical(f, 2);
        const oldReplays = await Promise.all(deliveries.map(call));
        expect(oldReplays.every((x) => x.result === 'restored_already' && x.deductCycle === 1), 'all coalesced prior-cycle events stay historical').toBe(true);
        await scenario('Replay all five old events during next cycle', f, 8);
        await call(revert(f, 'restore-cycle2'));
        expect(await qty(f.item.id), 'new cycle restores only its own quantity').toBe(10);
      } else {
        process.env.PROJECT_DEDUCTION_REVERT_MODE = 'flag';
        await mode('flag');
        const r = await call({ ...f.body, deductCycle: 2, eventId: `${run}-flag-mode-cycle2` });
        expect(r.result).toBe('already_processed');
        await scenario('Cycle 2 in flag mode', f, 10);
        process.env.PROJECT_DEDUCTION_REVERT_MODE = 'restore';
        await mode('restore');
      }
    }

    const blocked = await fixture('blocked');
    await seedHistorical(blocked);
    await call(revert(blocked, 'restore-cycle1'));
    await seedHistorical(blocked, 2);
    let r = await call({ ...blocked.body, deductCycle: 3, eventId: `${run}-blocked-deduct3` });
    expect(r).toMatchObject({ result: 'already_processed', deductCycle: 2 });
    await scenario('Cycle 3 before cycle 2 restoration', blocked, 8);
    expect((await db.select().from(deductions).where(eq(deductions.projectItemId, blocked.body.projectItemId))).length, 'rejected cycle creates no ledger').toBe(2);
    const noDeduct = await fixture('no-deduction');
    r = await call(revert(noDeduct, 'orphan'));
    expect(r.result, 'restore without applied deduction is ignored').toBe('ignored_no_deduction');
    await scenario('Restore without deduction', noDeduct, 10);
    r = await call({ ...noDeduct.body, deductCycle: 2 });
    expect(r.result === 'ignored' && r.reason === 'managed_in_projects' && r.ledger === null, 'cannot start at cycle 2').toBe(true);
    await scenario('Cycle 2 without cycle 1', noDeduct, 10);
  });

  it('a deleted restore target opens one review flag; a restore adds back only the deducted amount', async () => {
    const missing = await fixture('missing-target');
    await seedHistorical(missing);
    // Delete only the item created above; never delete pre-existing fixture/data.
    await db.delete(items).where(eq(items.id, missing.item.id));
    let r = await call(revert(missing, 'missing-revert'));
    expect(r.result === 'flagged_for_review' && r.reason === 'restore_target_missing' &&
      r.flag.details.reason === 'restore_target_missing' && !r.ledger.restoredAt, 'deleted target opens review flag, not a false restore').toBe(true);
    await scenario('Restore target deleted', missing, null);
    r = await call(revert(missing, 'missing-revert-new'));
    expect(r.result, 'missing-target different event reuses one open flag').toBe('already_flagged');
    await scenario('Another missing-target revert', missing, null);
    expect((await audits(missing.body.projectItemId, 'project_deduction_restore')).length, 'missing target writes no restore audit').toBe(0);
    expect((await db.select().from(flags).where(eq(flags.projectItemId, missing.body.projectItemId))).length, 'missing target has exactly one review flag').toBe(1);

    // Current on-hand may change independently after deduction: add exactly the
    // deducted amount to current quantity, never reset to the historic qty_before.
    const replenished = await fixture('replenished');
    await seedHistorical(replenished);
    await db.update(items).set({ quantity: 15 }).where(eq(items.id, replenished.item.id));
    r = await call(revert(replenished, 'after-restock'));
    expect(r.result === 'restored' && r.ledger.restoredQty === 2, 'restore amount comes from original deduction, not payload/current stock').toBe(true);
    await scenario('Restore after independent replenishment', replenished, 17);
  });

  it('one restore audit per restored cycle; pre-existing inventory rows unchanged', async () => {
    const ledger = await db.select().from(deductions).where(eq(deductions.projectId, run));
    const runAudits = await db.select().from(auditLogs).where(sql`${auditLogs.afterValues}->>'projectId' = ${run}`);
    for (const a of runAudits) ex.track('audit_logs', a.id);
    expect(ledger.length).toBeGreaterThan(0);
    for (const row of ledger) {
      const restores = runAudits.filter((a: any) => a.action === 'project_deduction_restore' && a.afterValues.ledgerId === row.id);
      expect(restores.length, 'exactly one restore audit per restored cycle').toBe(row.restoredAt ? 1 : 0);
      if (row.restoredAt) {
        expect(row.restoreAuditId === restores[0]!.id && row.restoredQty === row.qtyBefore! - row.qtyAfter!,
          'restore ledger references its exact audit and quantity').toBe(true);
      }
    }
    for (const table of tableNames) {
      expect(await fingerprint(table, ex.get(table)), `pre-existing inventory.${table} rows remain unchanged`).toEqual(baseline[table]);
    }
  });
});
