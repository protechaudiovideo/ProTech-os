import { sql } from 'drizzle-orm';
import type { Db } from '../db';

// A parcel can cover multiple items or jobs. Conflicting order and list identities
// cannot establish ownership. An explicit item link is independent evidence.
function assignments(jobId?: string, packageId?: string) {
  return sql`
    select m.core_project_id as job_id, l.package_id, i.item_name
      from projects.package_item_links l
      join projects.items i on i.id=l.project_item_id
      join projects.projects m on m.id=i.project_id
      where m.core_project_id is not null
      ${jobId ? sql`and m.core_project_id=${jobId}` : sql``}
      ${packageId ? sql`and l.package_id=${packageId}` : sql``}
    union all
    select coalesce(o.core_project_id,m.core_project_id), s.package_id, null::text
      from purchasing.shipments s join purchasing.orders o on o.id=s.order_id
      left join projects.projects m on m.id=o.project_id
      where s.package_id is not null and coalesce(o.core_project_id,m.core_project_id) is not null
        and (m.core_project_id is null or o.core_project_id is null or m.core_project_id=o.core_project_id)
      ${jobId ? sql`and coalesce(o.core_project_id,m.core_project_id)=${jobId}` : sql``}
      ${packageId ? sql`and s.package_id=${packageId}` : sql``}
  `;
}

export function jobPackageCount(jobId: string) {
  return sql`select count(distinct p.id)::int as n from (${assignments(jobId)}) a
    join protrack.packages p on p.id=a.package_id and not p.is_return`;
}

export async function packageJobs(db: Db, packageId: string) {
  return (await db.execute<{ id:string; name:string }>(sql`
    select distinct j.id, j.name from (${assignments(undefined, packageId)}) a
    join protrack.packages p on p.id=a.package_id and not p.is_return
    join core.projects j on j.id=a.job_id order by j.name,j.id`)).rows;
}

// A project number on an unassigned PO is a review lead, never a receipt or assignment.
export async function jobPackages(db: Db, jobId: string) {
  type Parcel = { id:string; trackingNumber:string; carrier:string; name:string|null; status:string;
    estimatedDelivery:Date|null; actualDelivery:Date|null; deliveryLocation:string|null;
    processedLocation:string|null; poNumber:string|null; items:string[]; linked:boolean };
  const result = await db.execute<Parcel>(sql`
    with assigned as (${assignments(jobId)}),
    numbered as (
      select upper(trim(j.number)) as number from core.projects j
      where j.id=${jobId} and upper(trim(j.number)) ~ '^P-[0-9]+$'
      and not exists (select 1 from core.projects other where other.id<>j.id and upper(trim(other.number))=upper(trim(j.number)))
    )
    select p.id, p.tracking_number as "trackingNumber", p.carrier, p.name, p.status,
      p.estimated_delivery as "estimatedDelivery", p.actual_delivery as "actualDelivery",
      p.delivery_location as "deliveryLocation", p.processed_location as "processedLocation", p.po_number as "poNumber",
      count(a.package_id)>0 as linked,
      coalesce(array_agg(distinct a.item_name order by a.item_name) filter(where a.item_name<>''),'{}') as items
    from protrack.packages p left join assigned a on a.package_id=p.id
    where not p.is_return and (a.package_id is not null or (
      exists (select 1 from numbered n where upper(p.po_number) ~ ('(^|[^A-Z0-9_-])'||n.number||'([^A-Z0-9_-]|$)'))
      and not exists (select 1 from projects.package_item_links l where l.package_id=p.id)
      and not exists (select 1 from purchasing.shipments s join purchasing.orders o on o.id=s.order_id
        where s.package_id=p.id and (o.project_id is not null or o.core_project_id is not null))
    ))
    group by p.id order by linked desc,p.created_at desc,p.id`);
  return { packages: result.rows.filter(r => r.linked), candidates: result.rows.filter(r => !r.linked) };
}
