import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { EngineeringContext } from '@shared/engineering';
import type { TestOutcome } from '@shared/engineering-corrections';
import type { TestEquipment, TestStep } from '@shared/engineering-tests';
import { engineeringTests as tests } from '@shared/schema/engineering-tests';
import { engineeringReviews as reviews } from '@shared/schema/engineering';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { conflict } from '../lib/http';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { loadPrincipal } from '../access/permissions';
import { loadContext } from './context';
import { designGate, holdCategory } from './design-holds';

type Tx = Pick<Db, 'execute' | 'select' | 'insert' | 'update'>;
export type Task = typeof tests.$inferSelect;
export const basis = (quoteId: string, items: TestEquipment[]) =>
  sql<string>`core.bench_basis(${quoteId},${JSON.stringify(items)}::jsonb)`;

export function kit(ctx: EngineeringContext, ids: string[]): TestEquipment[] {
  return ctx.lines
    .filter((l) => ids.includes(l.id) && l.selected)
    .map(({ id, productId, name, model, sku, manufacturer, quantity, location }) => ({
      id,
      productId,
      name,
      model,
      sku,
      manufacturer,
      quantity: Math.max(1, Math.ceil(quantity)),
      location,
    }));
}

export async function addTest(
  tx: Tx,
  ctx: Pick<EngineeringContext, 'quoteId' | 'quoteRevision'>,
  assignee: string,
  critical: boolean,
  title: string,
  equipment: TestEquipment[],
  steps: TestStep[],
  findingId?: string,
  alternatives: string[] = [],
) {
  const [{ snapshot }] = (
    await tx.execute<{ snapshot: string }>(sql`select ${basis(ctx.quoteId, equipment)} as snapshot`)
  ).rows;
  const testKey = sha256(JSON.stringify([snapshot, title, steps, equipment, critical]));
  const [created] = await tx
    .insert(tests)
    .values({
      quoteId: ctx.quoteId,
      quoteRev: ctx.quoteRevision!,
      testKey,
      basis: snapshot,
      findingId,
      critical,
      title,
      steps,
      equipment,
      alternatives,
      assignee,
      activeAt: critical || findingId?.startsWith('route:') ? new Date() : null,
    })
    .onConflictDoNothing()
    .returning();
  return created;
}

const expectations: Record<string, string> = {
  'Source selection': 'The intended music source starts in the control interface without a separate phone stream.',
  'Audio transport': 'The remote amplifier plays the selected source over the proposed connection.',
  Synchronization: 'Both zones stay in sync during grouping and playback.',
  'Zone volume': 'The remote volume changes independently while the original zone stays unchanged.',
  Equalization: 'The required EQ adjustments affect the remote speakers.',
};
export async function syncBench(tx: Tx, row: typeof reviews.$inferSelect, ctx: EngineeringContext) {
  let added = false;
  for (const f of row.result.findings) {
    if (f.status !== 'testing_required' || f.readOnly) continue;
    const requirement = row.result.requirements.find((r) => r.id === f.requirementId);
    const items = kit(ctx, f.lineIds);
    if (!items.length) continue;
    const task = await addTest(
      tx,
      ctx,
      row.authorId,
      f.critical,
      f.title,
      items,
      [{ action: f.nextStep, expected: expectations[f.title] || requirement?.text || f.detail }],
      f.id,
      f.alternatives,
    );
    if (task && !task.critical) added = true;
  }
  if (added) await activate(tx, ctx.quoteId);
}

// Phase 3's manual evidence remains part of the decision log. Only a matching
// single-step task on an unchanged design may consume it.
export async function recordBenchEvidence(
  tx: Tx,
  quoteId: string,
  id: string,
  actor: string,
  outcome: TestOutcome,
  evidence: string,
) {
  const tasks = await tx
    .select()
    .from(tests)
    .where(
      and(
        eq(tests.quoteId, quoteId),
        eq(tests.findingId, id),
        sql`${tests.basis}=core.bench_basis(${tests.quoteId},${tests.equipment})`,
      ),
    )
    .for('update');
  for (const task of tasks) {
    if (task.steps.length !== 1) continue;
    if (!task.critical && outcome !== 'unable') {
      const have = await availability(tx, task.quoteId);
      if (!task.activeAt || task.equipment.some((e) => have(e).available < e.quantity))
        throw conflict('Confirm equipment availability before recording this result.');
    }
    await tx
      .update(tests)
      .set({
        outcome,
        resolutionBasis: task.basis,
        revision: randomUUID(),
        updatedAt: new Date(),
        history: [
          ...task.history,
          { action: outcome, at: new Date().toISOString(), actor, note: evidence, observations: [evidence] },
        ],
      })
      .where(eq(tests.id, task.id));
  }
}

export async function assertBench(db: Pick<Db, 'execute'>, quoteId: string) {
  const result = await db.execute(
    sql`select 1 from core.engineering_pending_tests where quote_id=${quoteId} and critical limit 1`,
  );
  if (result.rows.length)
    throw conflict(
      'Resolve the critical equipment tests in Engineering before presenting this proposal.',
      'engineering_hold',
    );
}

export async function assertChangeBench(db: Pick<Db, 'execute'>, changeId: string) {
  const { rows } = await db.execute<{ id: string }>(sql`select ref_id as id from proposals.change_order_links
    where kind='quote' and lifecycle_change_order_id=${changeId}`);
  for (const { id } of rows) {
    if (holdCategory(await designGate(db, id)))
      throw conflict('This change order needs an update before it can be shared.', 'engineering_hold');
  }
}

export async function engineeringBlockers(db: Pick<Db, 'execute'>, jobId: string) {
  const { rows } = await db.execute<{
    title: string;
    outcome: string;
  }>(sql`select distinct t.id,t.title,t.outcome from core.engineering_pending_tests t
 join core.engineering_job_tests j on j.id=t.id where j.job_id=${jobId}`);
  return rows.map(
    (r) =>
      'Engineering · ' +
      r.title +
      ' · ' +
      (['failed', 'partial', 'unable'].includes(r.outcome) ? r.outcome : 'test required'),
  );
}

// Use actual cumulative receiving counts. An arrival scan, tracking status or
// tested/provisioned checkbox alone is never proof of receipt.
export async function receipts(db: Pick<Db, 'execute'>, quoteId: string) {
  const { rows } = await db.execute<{
    lineId: string;
    itemId: string;
    received: number;
    pickup: boolean;
    part: string;
  }>(sql`
 select l.line_id as "lineId",i.id as "itemId",coalesce(i.model_part_sku,'') as part,
 case when exists (select 1 from purchasing.room_requirements r where r.item_id=i.id and r.archived_at is null) then
   (select coalesce(sum(c.quantity),0)::int from purchasing.custody c join purchasing.room_requirements r on r.id=c.requirement_id
     where r.item_id=i.id and r.archived_at is null and c.state in ('usable','staged','loaded','installed') and c.bench_passed is not false)
 else greatest(coalesce(i.qty_staged,0),coalesce(i.qty_installed,0),coalesce(i.qty_from_locker,0)+
 (select coalesce(sum(o.received_quantity),0)::int from purchasing.order_lines o where o.project_item_id=i.id)) end as received,
 (lower(coalesce(i.last_updated_status_1,'')) in ('staples','nextfab','delivered','received','onsite')
  or exists (select from projects.package_item_links pl join protrack.packages pkg on pkg.id=pl.package_id
    where pl.project_item_id=i.id and pkg.status in ('delivered','picked_up') and not pkg.is_return and pkg.is_archived is not true)) as pickup
 from core.engineering_material_links l join projects.items i on i.id=l.item_id where l.quote_id=${quoteId}
 and lower(coalesce(i.last_updated_status_1,''))<>'returned'`);
  return rows;
}

export async function availability(db: Pick<Db, 'execute' | 'select'>, quoteId: string) {
  const items = await receipts(db, quoteId);
  const siblings = await db
    .select({ units: tests.units, equipment: tests.equipment })
    .from(tests)
    .where(eq(tests.quoteId, quoteId));
  return (e: TestEquipment) => {
    const receipt = items.find((i) => i.lineId === e.id && i.part === (e.model || e.sku));
    const held = siblings
      .filter((t) =>
        t.equipment.some(
          (l) => l.id === e.id && l.model === e.model && l.sku === e.sku && l.manufacturer === e.manufacturer,
        ),
      )
      .flatMap((t) => t.units)
      .filter((u) => u.lineId === e.id && !u.disposition)
      .reduce((n, u) => n + u.quantity, 0);
    return {
      lineId: e.id,
      itemId: receipt?.itemId ?? null,
      received: receipt?.received ?? 0,
      pickup: !!receipt?.pickup,
      available: (receipt?.received ?? 0) + held,
    };
  };
}

export async function activate(db: Pick<Db, 'execute' | 'select' | 'update'>, quoteId: string) {
  const waiting = await db
    .select()
    .from(tests)
    .where(and(eq(tests.quoteId, quoteId), sql`active_at is null and outcome is distinct from 'redesigned'`));
  if (!waiting.length) return;
  const have = await availability(db, quoteId);
  for (const task of waiting)
    if (task.equipment.every((e) => have(e).available >= e.quantity)) {
      await db
        .update(tests)
        .set({ activeAt: new Date(), revision: randomUUID(), updatedAt: new Date() })
        .where(and(eq(tests.id, task.id), eq(tests.revision, task.revision)));
    }
}
export async function activateMaterials(db: Db, itemIds: string[]) {
  if (!itemIds.length) return;
  const { rows } = await db.execute<{ id: string }>(
    sql`select distinct quote_id as id from core.engineering_material_links where item_id in (${sql.join(
      itemIds.map((id) => sql`${id}`),
      sql`,`,
    )})`,
  );
  for (const row of rows) await activate(db, row.id);
}

export async function benchTick(db: Db) {
  // Only previously saved current Engineering reviews. Do not scan historical jobs.
  const saved = await db
    .select()
    .from(reviews)
    .where(
      and(
        eq(reviews.tenantId, PROTECH_TENANT),
        sql`
 exists(select from proposals.quotes q where q.id=${reviews.quoteId} and q.rev=${reviews.quoteRev})
 and exists(select from jsonb_array_elements(${reviews.result}->'findings') f where f->>'status'='testing_required'
 and not exists(select from core.engineering_tests t where t.quote_id=${reviews.quoteId} and t.finding_id=f->>'id'))`,
      ),
    )
    .limit(5);
  for (const row of saved) {
    const p = await loadPrincipal(db, row.authorId);
    if (!p || !['edit', 'manage'].includes(p.access.proposals)) continue;
    await db.transaction(async (tx) => {
      const locked = await tx.execute(
        sql`select 1 from proposals.quotes where id=${row.quoteId} and rev=${row.quoteRev} for share`,
      );
      if (locked.rows.length) await syncBench(tx, row, await loadContext(tx, row.quoteId, p));
    });
  }
  const { rows } = await db.execute<{
    id: string;
  }>(sql`select distinct t.quote_id as id from core.engineering_tests t join core.engineering_material_links l using(quote_id)
 where active_at is null and outcome is distinct from 'redesigned' limit 100`);
  for (const row of rows) await activate(db, row.id);
}
