import { eq, sql } from 'drizzle-orm';
import { items, projects } from '@shared/schema/projects';
import { plannedLaborSummary } from '@shared/projects/labor';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { type EquipmentRates, verifiedEquipmentLabor } from '../dtools/labor-records';
import { conflict } from '../lib/http';
import { archivedProject, isPartsAllowance, matchingEquipment } from './archived-equipment';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export async function allowanceLabor(db: Pick<Db, 'execute'>, projectId: string) {
  const [row] = (await db.execute<{ installHours: number; programmingHours: number }>(sql`
    select a.allowance_install_hours as "installHours", a.allowance_programming_hours as "programmingHours"
    from projects.labor_transfers a join projects.projects p on p.id=a.project_id and p.dtools_project_id=a.source_id
    where a.project_id=${projectId} and (a.allowance_install_hours>0 or a.allowance_programming_hours>0)`)).rows;
  return row;
}

// Import and repair only ever fill missing estimates. Do not replay acceptance,
// rewrite a receipt, edit the contract, or run purchasing/inventory actions.
export async function transferLabor(tx: Tx, projectId: string, sourceId: string, options: {
  mode: 'import' | 'refresh' | 'preview' | 'apply'; runId?: number; userId?: string;
}) {
  const [target] = await tx.select({ status: projects.status, source: projects.dtoolsProjectId })
    .from(projects).where(eq(projects.id, projectId)).for('update');
  if (target?.source !== sourceId || target.status !== 'Active') throw conflict('Check the active project and linked D-Tools ID.');
  const archive = await archivedProject(tx, projectId);
  if (options.runId && archive?.runId !== options.runId) throw conflict('Source unavailable or refresh changed. Check the linked project again.');
  const [previous] = (await tx.execute<{ source_id: string; run_id: number | null }>(sql`
    select source_id,run_id from projects.labor_transfers where project_id=${projectId}`)).rows;
  if (previous && (previous.source_id !== sourceId ||
      (previous.run_id != null && previous.run_id !== archive?.runId))) {
    throw conflict('This project has a different labor source. Reconcile it before transferring.');
  }
  const labor = archive && verifiedEquipmentLabor(archive.raw);
  if (!archive || !labor?.size) {
    if (options.mode === 'import') await tx.execute(sql`
      insert into projects.labor_transfers(project_id,source_id) values (${projectId},${sourceId})
      on conflict do nothing`);
    return { projectId, status: 'unverified', updated: 0 };
  }
  const saved = await tx.select().from(items).where(eq(items.projectId, projectId)).for('update');
  const planned = new Map<string, EquipmentRates>();
  const unresolved: string[] = [];
  const hasAllowance = saved.some(i => isPartsAllowance({name:i.itemName}) ||
    isPartsAllowance({brand:i.brand,model:i.modelPartSku}));
  const allowance = { installHours: 0, programmingHours: 0 };
  if (!hasAllowance) for (const p of archive.products) {
    const rate = labor.get(p);
    if (!rate || !isPartsAllowance(p)) continue;
    allowance.installHours += rate.installHoursPerUnit * Number(p.quantity);
    allowance.programmingHours += rate.programmingHoursPerUnit * Number(p.quantity);
  }
  // Two local rows may match the same product. Only accept a complete set
  // of interchangeable candidates or a unique one-to-one assignment.
  const candidates = saved.map(item => ({ item, matches: matchingEquipment(archive, item) }));
  const uses = new Map<object, number>();
  for (const { matches } of candidates) for (const p of matches) uses.set(p, (uses.get(p) ?? 0) + 1);
  for (const { item, matches } of candidates) {
    if (item.installHoursPerUnit != null && item.programmingHoursPerUnit != null &&
        (item.prewireHoursPerUnit != null || !matches.some(p => labor.get(p)?.prewireHoursPerUnit != null))) continue;
    const rate = matches[0] && labor.get(matches[0]);
    const consistent = rate && matches.every(p => {
      const r = labor.get(p);
      return uses.get(p)! <= matches.length && r?.installHoursPerUnit === rate.installHoursPerUnit &&
        r.programmingHoursPerUnit === rate.programmingHoursPerUnit && r.prewireHoursPerUnit === rate.prewireHoursPerUnit;
    });
    if (!consistent || (item.installHoursPerUnit != null && item.installHoursPerUnit !== rate.installHoursPerUnit) ||
        (item.programmingHoursPerUnit != null && item.programmingHoursPerUnit !== rate.programmingHoursPerUnit) ||
        (item.prewireHoursPerUnit != null && rate.prewireHoursPerUnit != null && item.prewireHoursPerUnit !== rate.prewireHoursPerUnit)) {
      unresolved.push(item.id);
      continue;
    }
    planned.set(item.id, rate);
  }
  const result = {
    projectId, sourceId, runId: archive.runId, status: options.mode === 'preview' ? 'preview' : 'applied',
    rows: saved.length, updated: planned.size, unresolved, allowance,
    planned: plannedLaborSummary(saved.map(i => ({ ...i, ...planned.get(i.id) })), allowance),
  };
  if (options.mode === 'preview') return result;
  if (planned.size) {
    const values = [...planned].map(([id, rate]) => sql`(${id}::varchar,${rate.installHoursPerUnit}::float8,
      ${rate.programmingHoursPerUnit}::float8,${rate.prewireHoursPerUnit ?? null}::float8)`);
    await tx.execute(sql`update projects.items i set
      install_hours_per_unit=coalesce(i.install_hours_per_unit,v.install),
      programming_hours_per_unit=coalesce(i.programming_hours_per_unit,v.program),
      prewire_hours_per_unit=coalesce(i.prewire_hours_per_unit,v.prewire),
      updated_at=now(), updated_by_user_id=coalesce(${options.userId ?? null},i.updated_by_user_id)
      from (values ${sql.join(values,sql`,`)}) as v(id,install,program,prewire)
      where i.project_id=${projectId} and i.id=v.id`);
  }
  await tx.execute(sql`insert into projects.labor_transfers(project_id,source_id,run_id,allowance_install_hours,allowance_programming_hours)
    values (${projectId},${sourceId},${archive.runId},${allowance.installHours},${allowance.programmingHours})
    on conflict(project_id) do update set run_id=excluded.run_id,updated_at=now(),
      allowance_install_hours=excluded.allowance_install_hours,allowance_programming_hours=excluded.allowance_programming_hours
    where labor_transfers.source_id=excluded.source_id and labor_transfers.run_id is null`);
  await audit(tx, null, { module: 'projects', action: 'projects.transfer_labor.' + options.mode, entity: 'project',
    entityId: projectId, after: { ...result, itemIds: [...planned.keys()], userId: options.userId } });
  return result;
}

// Only new imports that explicitly requested an exact source are eligible.
// No historical sweep. A later successful archive can supply missing evidence.
export async function resolvePendingLabor(db: Db, runId: number) {
  const pending = (await db.execute<{ id: string; source_id: string }>(sql`
    select p.id,t.source_id from projects.labor_transfers t join projects.projects p on p.id=t.project_id
    join core.dt_sync_records d on d.run_id=${runId} and d.kind='project' and d.source_id=t.source_id
    where t.run_id is null and p.dtools_project_id=t.source_id and p.status='Active'
    order by t.updated_at limit 50`)).rows;
  for (const row of pending) {
    try {
      await db.transaction(tx => transferLabor(tx, row.id, row.source_id, { mode:'refresh', runId }));
    } catch {
      console.warn('Project labor pending until next verified refresh', row.id);
    }
  }
}
