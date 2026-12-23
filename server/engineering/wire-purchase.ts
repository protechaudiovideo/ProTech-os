import { sql } from 'drizzle-orm';
import type { QuoteContent } from '@shared/proposals/schemas';
import type { Db } from '../db';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { wireRuns } from './wire-routes';

type RouteTask = { id: string; revision: string; lines: string[]; measured: boolean };
type CheckedWire = { hold?: string; revisions: string[] };

// Resolve via the exact sold line, never by a shared SKU, similar room name or
// total footage. A purchase for a different room can proceed independently.
export async function wirePurchase(db: Pick<Db, 'execute'>, itemIds: string[]) {
  const result = new Map<string, CheckedWire>();
  if (!itemIds.length) return result;
  const { rows } = await db.execute<{
    content: QuoteContent;
    items: Record<string, string>;
    tasks: RouteTask[] | null;
  }>(sql`
    select core.engineering_quote_content(q.id) as content, jsonb_object_agg(l.line_id,l.item_id) items,
      (select jsonb_agg(jsonb_build_object(
        'id',t.id,'revision',t.revision,'lines',array(select e->>'id' from jsonb_array_elements(t.equipment) e),
        'measured', t.outcome='passed' and t.resolution_basis=t.basis and t.basis=core.bench_basis(q.id,t.equipment)))
       from core.engineering_tests t where t.quote_id=q.id and t.finding_id like 'route:%') tasks
    from core.engineering_material_links l join proposals.quotes q on q.id=l.quote_id
    where q.tenant_id=${PROTECH_TENANT} and q.status='accepted'
      and l.item_id in (${sql.join(
        itemIds.map((id) => sql`${id}`),
        sql`,`,
      )}) group by q.id`);
  for (const { content, items, tasks } of rows) {
    for (const run of wireRuns(content)) {
      const proof = tasks?.find(
        (t) =>
          t.measured && t.lines[0] === run.endpoint.id && run.cableIds.every((id) => t.lines.includes(id)),
      );
      for (const lineId of run.cableIds) {
        if (!Object.hasOwn(items, lineId)) continue;
        const item = items[lineId];
        const check: CheckedWire = result.get(item) ?? { revisions: [] };
        if (!proof)
          check.hold =
            run.room + ' · Record the actual cable route and wire type in Engineering before ordering.';
        else check.revisions.push(proof.id + '/' + proof.revision);
        result.set(item, check);
      }
    }
  }
  return result;
}
