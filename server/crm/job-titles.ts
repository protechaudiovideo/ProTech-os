import { sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { distinctProjectLabels } from '@shared/project-display';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { hasScope } from '../access/middleware';
import { mappedProjectName, projectScopeColumns } from '../projects/project-row-mapping';

// Only enrich the jobs the caller has already authorized. Customer-only photos
// never inherit a job by name, address or recency. Group before returning to
// avoid multiplying cards when several materials lists refer to the same job.
export async function jobTitles(db: Db, principal: Principal, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const equipment = atLeast(principal.access.projects ?? 'none', 'view') && hasScope(principal, 'projects', 'view');
  const rows = await db.execute(sql`
    select j.id, j.name, j.customer_id, c.display_name as client_name, coalesce(j.dtools_created_at,j.created_at) as created_at
      ${equipment ? sql`, case when count(distinct p.id) = 1 then min(p.name) end as list_name,
        ${projectScopeColumns}` : sql``}
    from core.projects j left join core.customers c on c.id=j.customer_id
    ${equipment ? sql`left join projects.projects p on p.core_project_id=j.id
      left join projects.items i on i.project_id=p.id` : sql``}
    where j.id in (${sql.join([...new Set(ids)].map(id => sql`${id}`),sql`, `)})
    group by j.id, c.display_name`);
  return distinctProjectLabels(rows.rows.map(row => ({
    id: String(row.id), group: String(row.customer_id ?? row.id), createdAt: row.created_at as Date | string,
    label: mappedProjectName({ ...row, linked_client: { jobName: row.list_name as string | null } }),
  })));
}

export async function titledJobs<T extends { id: string }>(db: Db, principal: Principal, jobs: T[]) {
  const labels = await jobTitles(db, principal, jobs.map(j => j.id));
  return jobs.map(j => ({ ...j, displayProjectName: labels.get(j.id) }));
}
