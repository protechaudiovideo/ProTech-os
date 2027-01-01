import { sql } from 'drizzle-orm';
import type { Db } from '../db';

export const FIELD_HISTORY = 'This field history is read-only. Open the primary materials list to make changes.';

// Check both IDs when supplied. A stale Inventory payload must not be able to
// bypass the item's actual parent by sending a different project ID.
export async function isFieldHistory(db: Pick<Db, 'execute'>, ids: { projectId?: string; itemId?: string }, lock = false) {
  const result = await db.execute<{ history_of_id: string | null }>(sql`
    select p.history_of_id from projects.projects p
    where p.id = ${ids.projectId ?? null}
       or p.id = (select i.project_id from projects.items i where i.id = ${ids.itemId ?? null})
    order by p.id ${lock ? sql`for share` : sql``}`);
  return result.rows.some(p => p.history_of_id !== null);
}
