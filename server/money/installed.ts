import { sql } from 'drizzle-orm';
import { productCheckHold } from '@shared/product-checks';
import type { Db } from '../db';
import { jobLines } from '../lifecycle/readiness';
import { fulfillmentEvidence } from '../purchasing/fulfillment';

/** A tracked room allocation supersedes legacy Projects flags, even when
 * nothing has been installed yet. Keep all supplier facts out of this view. */
export async function installationLines(db: Db, jobId: string) {
  const list = await jobLines(db, jobId);
  const proof = await fulfillmentEvidence(db, list.rows.map(r => String(r.id)));
  const rows = list.rows.map(line => {
    const tracked = proof.get(String(line.id));
    const required = Number(line.qty_required ?? 0);
    const physical = !!tracked?.rooms.length;
    const legacy = Number(line.qty_installed ?? 0);
    const installed = physical ? tracked!.installed
      : legacy > 0 ? legacy : line.installed === 'Yes' ? required : 0;
    // The discrepancy follows the line even before the warehouse assigns a
    // room. Keep the actual count visible while approval is on hold.
    const check = tracked?.hold === productCheckHold;
    const hold = check || (physical && !!tracked!.hold);
    const done = !hold && installed > 0 && installed >= required;
    return { line, required, installed, tracked: physical, hold, done,
      ...(check ? { checkProjectId: String(line.project_id) } : {}) };
  });
  return { rows, hasMaterialsList: list.hasMaterialsList };
}

/** Recheck current custody even when a job has no formal room visit plan.
 * Partially installed work needs an open minor punch item with a return owner. */
export async function trackedInstallationConflict(db: Db, jobId: string, allowMinor = false): Promise<string | null> {
  const { rows } = await installationLines(db, jobId);
  if (rows.some(r => r.checkProjectId !== undefined)) return productCheckHold;
  const tracked = rows.filter(r => r.tracked);
  if (tracked.some(r => r.hold)) return 'Review the current room allocation and equipment checks.';
  if (!tracked.length) return null;
  if (!tracked.some(r => r.installed > 0)) return 'Confirm the physical installation in Inventory.';
  if (tracked.every(r => r.done)) return null;
  if (allowMinor) {
    const active = await db.execute(sql`select 1 from core.job_punch_items p join core.users u on u.id = p.owner_id
      where p.job_id=${jobId} and p.resolved_on is null and not p.blocking and u.is_active
        and not exists (select 1 from core.job_punch_items b where b.job_id=p.job_id and b.resolved_on is null and b.blocking)
      limit 1`);
    if (active.rows.length) return null;
  }
  return 'Confirm remaining equipment or assign the unfinished work with a return date.';
}
