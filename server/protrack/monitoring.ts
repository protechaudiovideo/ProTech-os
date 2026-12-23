// One retry clock per parcel. Keep the last successful response even during an
// outage. Never store response bodies, provider URLs or credentials here.
import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { estimateDay } from './delivery-day';
import type { PackageStatus } from '@shared/schema/protrack';

export function nextMinutes(status: PackageStatus, failure: string | null, attempts: number) {
  if (failure === 'authentication' || failure === 'access_denied' || failure === 'unconfigured') return 60;
  if (failure === 'rate_limited') return 30;
  if (failure) return Math.min(60, 5 * 2 ** Math.min(4, Math.max(0, attempts - 1)));
  return status === 'out_for_delivery' ? 5 : 30;
}

export async function recordCheck(db: Db, id: string, carrier: string, failure: string | null, minutes: number) {
  await db.execute(sql`
    insert into protrack.carrier_checks as c(package_id,carrier,checked_at,success_at,failure,failures,next_check)
    values (${id},${carrier},now(),${failure ? sql`null` : sql`now()`},${failure},${failure ? 1 : 0},
      now()+(${minutes}::integer * interval '1 minute'))
    on conflict (package_id) do update set
      carrier=excluded.carrier, checked_at=now(), next_check=excluded.next_check,
      success_at=case when excluded.carrier=c.carrier then coalesce(excluded.success_at,c.success_at) else excluded.success_at end,
      failure=excluded.failure, failures=case when excluded.failure is null then 0
        when excluded.carrier=c.carrier then c.failures+1 else 1 end`);
}

export async function trackingHealth(db: Db) {
  const { rows } = await db.execute<{carrier:string; last:string|null; problem:string|null}>(sql`
    select carrier, max(success_at) as last,
      (array_agg(failure order by checked_at desc))[1] as problem
    from protrack.carrier_checks group by carrier`);
  return new Map(rows.map(row => [row.carrier, { ...row, last:row.last ? new Date(row.last) : null }]));
}

// The mailbox review endpoint is restricted to signed-in admins. Only report
// active parcels, split by direction. A carrier check alone doesn't mean the parcel moved.
export async function trackingAlerts(db: Db) {
  const { rows } = await db.execute(sql`
    select id, name, "trackingNumber", "isReturn", reason from (
      select p.id, p.is_return as "isReturn", p.acknowledged_issue, p.acknowledged_at, coalesce(nullif(p.name,''), 'Package') as name, p.tracking_number as "trackingNumber", p.created_at,
      case
        when p.status='exception' then 'Carrier reported a problem'
        when ${estimateDay(sql`p.estimated_delivery`)} < ((now() at time zone 'America/New_York')::date) then 'Past estimated delivery'
        when c.failures>=3 and c.failure<>'unconfigured' then 'Repeated carrier lookup failures'
        when p.status='pending' and p.created_at < now()-interval '3 days' then 'Waiting for shipment confirmation'
        when p.status in ('in_transit','out_for_delivery') and
          coalesce((select max(t.timestamp) from protrack.tracking_events t where t.package_id=p.id),p.created_at)
          < now()-interval '4 days' then 'No recent tracking event'
      end as reason
      from protrack.packages p left join protrack.carrier_checks c on c.package_id=p.id
      where p.is_archived is not true and p.status not in ('processed','delivered','canceled','picked_up')
    ) q where reason is not null and (
      reason is distinct from acknowledged_issue or acknowledged_at is null or exists (
        select 1 from protrack.tracking_events e where e.package_id=q.id and e.timestamp > q.acknowledged_at
      )
    ) order by created_at desc, id`);
  return rows;
}
