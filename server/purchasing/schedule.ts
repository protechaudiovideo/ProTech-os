import { inArray, sql } from 'drizzle-orm';
import { purchaseOrders } from '@shared/schema';
import type { Db } from '../db';
import { jobInstallDate } from '../lifecycle/install-date';
import { notify } from '../platform/notifications';
import { getBusinessRules } from '../rules/store';
import { orderTitle, purchasingRecipients } from './orders';
import { refreshOrderWindows } from './shortage';

// Run after the scheduling transaction releases its locks. Claims lock the
// cart first, then re-read the current visit and job schedule independently.
// A second schedule edit reads the latest dates before updating any window.
export async function recheckScheduledOrders(db: Db, jobId: string, source: 'job' | 'visit') {
  if (source === 'job') {
    // An earlier list edit may still be waiting for the daily list watcher.
    // Release this checkpoint lock before touching orders. Claims take a
    // share lock on these flags after locking an order.
    await db.execute(sql`update purchasing.job_flags f set last_install_date = p.project_date
        from projects.projects p join core.job_lifecycle jl on jl.job_id = p.core_project_id
        where p.core_project_id = ${jobId} and f.project_id = p.id
          and (jl.install_start is not null or jl.install_date_cleared)
          and f.last_install_date is distinct from p.project_date`);
  }
  const changed = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'order-windows:' + jobId}))`);
    const { rows } = await tx.execute<{ projectId: string; installDate: string | null }>(sql`
      select p.id as "projectId", ${jobInstallDate(sql`p.project_date`)}::text as "installDate"
      from projects.projects p left join core.job_lifecycle jl on jl.job_id = p.core_project_id
      where p.core_project_id = ${jobId} and exists (
        select from purchasing.orders o where o.project_id = p.id and o.core_project_id = ${jobId}
      ) order by p.id`);
    if (!rows.length) return [];
    const rules = await getBusinessRules(tx);
    const ids: string[] = [];
    for (const list of rows) {
      ids.push(
        ...(await refreshOrderWindows(
          tx,
          { ...list, coreProjectId: jobId },
          rules,
          source === 'job' ? 'Install date moved.' : 'Room visit changed.',
        )),
      );
    }
    if (!ids.length) return [];
    const o = purchaseOrders;
    return tx
      .select({
        id: o.id,
        vendor: o.vendor,
        poName: o.poName,
        customerName: o.customerName,
        jobName: o.jobName,
        dateMovedAt: o.dateMovedAt,
        dateMovedNote: o.dateMovedNote,
      })
      .from(o)
      .where(inArray(o.id, ids))
      .orderBy(o.id);
  });
  const [first] = changed;
  if (!first) return;
  const single = changed.length === 1;
  await notify(db, {
    userIds: await purchasingRecipients(db, { editors: true }),
    module: 'purchasing',
    kind: 'install_date_moved',
    title: single
      ? `Check delivery for ${orderTitle(first)}`.slice(0, 300)
      : `Check delivery for ${changed.length} orders`,
    body: single
      ? (first.dateMovedNote ?? 'Review the current delivery window before checkout.')
      : changed.map(orderTitle).join(', ').slice(0, 500),
    url: single ? `/purchasing/orders/${first.id}` : '/purchasing/orders?flag=date_moved',
    dedupeKey: `purchasing:window:${first.id}:${first.dateMovedAt?.toISOString()}`,
  });
}
