import { sql } from 'drizzle-orm';
import type { Principal } from '../../access/permissions';
import { canRead } from '../../crm/hub';
import type { Db } from '../../db';
import { proposalRelease } from '../../projects/accepted-plan';

// Show only the parts of the handoff the reader can inspect in their own modules.
// Join on the frozen material list and CRM job together, never a client name.
export async function readPlanning(
  db: Db, principal: Principal, jobId: string | null, listId: string | null,
) {
  const projects = canRead(principal, 'projects');
  const purchasing = canRead(principal, 'purchasing');
  const racks = canRead(principal, 'rackbuilder');
  if (!jobId || !listId || !(projects || purchasing || racks)) return undefined;
  const [row] = (await db.execute<{
    release: 'pending_deposit' | 'released' | null;
    checklist: string | null;
    tasks: number;
    rack_ids: string[];
    rack_status: string | null;
  }>(sql`
    select ${proposalRelease(sql`p.id`)} as release, c.status as checklist,
      (select coalesce(sum(jsonb_array_length(section->'tasks')), 0)::int
       from jsonb_array_elements(c.sections) section) as tasks,
      array(select r.id from rackbuilder.project_racks r
        join rackbuilder.projects rp on rp.id = r.project_id
        where rp.core_project_id = p.core_project_id and not rp.archived order by r.id) as rack_ids,
      case when d.finished_at is not null then d.result when d.list_id is not null then 'Pending' end as rack_status
    from projects.projects p
    left join projects.technician_checklists c on c.project_id = p.id
    left join rackbuilder.draft_requests d on d.list_id = p.id and d.job_id = p.core_project_id
    where p.id = ${listId} and p.core_project_id = ${jobId}
  `)).rows;
  if (!row) return undefined;
  return {
    ...(projects && { technician: { status: row.checklist, tasks: row.tasks, workRelease: row.release } }),
    ...(purchasing && { purchasing: { depositCleared: row.release === 'released' } }),
    ...(racks && { rack: { status: row.rack_status, ids: row.rack_ids } }),
  };
}
