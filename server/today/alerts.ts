// Module alerts into the one notification feed (TOD-030..TOD-035): low stock, package problems and vendor balance
// problems are checked every 30 minutes and each person with access to the module hears about each one once
// (notification dedupe keys); rack lock changes and inbox items notify when they happen. Phone push follows the
// person's choices per category (urgent ones push by default).
import type { Db } from '../db';
import { notify } from '../platform/notifications';
import { usersWithAccess } from '../access/recipients';
import { easternDate } from '@shared/today';
import { balanceSites, lowStockItems, packageExceptions } from './sources';

export async function scanModuleAlerts(db: Db, now = new Date()) {
  const out = { lowStock: 0, packageExceptions: 0, balances: 0 };

  const low = await lowStockItems(db, 200);
  if (low.length) {
    const people = await usersWithAccess(db, 'inventory', 'edit');
    for (const item of low.filter((i) => !i.ordered)) {
      out.lowStock += await notify(db, {
        userIds: people, module: 'inventory', kind: 'low_stock', category: 'low_stock',
        title: `Low stock: ${item.name}`.slice(0, 300),
        body: [item.quantity === null ? 'Running low' : `${item.quantity} left`, item.location].filter(Boolean).join(' · '),
        url: item.locationId ? `/inventory/location/${item.locationId}/${item.folderId}?highlight=${item.id}` : '/inventory/low-stock',
        // Again only if the count changes while it stays low.
        dedupeKey: `low-stock:${item.id}:${item.quantity ?? 'low'}`,
      });
    }
  }

  const problems = await packageExceptions(db);
  if (problems.length) {
    const people = await usersWithAccess(db, 'protrack', 'view');
    for (const p of problems) {
      out.packageExceptions += await notify(db, {
        userIds: people, module: 'protrack', kind: 'package_exception', category: 'package_exception',
        title: `Package problem: ${p.name}`.slice(0, 300),
        body: [`${p.carrier.toUpperCase()} reports a problem`, p.po, p.location].filter(Boolean).join(' · '),
        url: `/protrack?q=${encodeURIComponent(p.tracking)}`, dedupeKey: `package-exception:${p.id}`,
      });
    }
  }

  const sites = (await balanceSites(db, easternDate(now))).filter((s) => s.problem);
  if (sites.length) {
    const people = await usersWithAccess(db, 'balances', 'view');
    for (const s of sites) {
      out.balances += await notify(db, {
        userIds: people, module: 'balances', kind: 'balance_problem', category: 'balances',
        title: `${s.name}: balance not read`, body: s.problem ?? undefined, url: '/balances',
        dedupeKey: `balances:${s.site}:${s.runId ?? 'none'}`,
      });
    }
  }
  return out;
}

/** Rack locked for install or unlocked again: tell the other Rack Builder editors (TOD-034). */
export async function notifyRackLock(db: Db, rack: { id: string; name: string; jobName: string | null }, locked: boolean, actor: { id: string; name: string }) {
  const people = (await usersWithAccess(db, 'rackbuilder', 'edit')).filter((id) => id !== actor.id);
  if (!people.length) return 0;
  return notify(db, {
    userIds: people, module: 'rackbuilder', kind: locked ? 'rack_locked' : 'rack_unlocked', category: 'rack_lock',
    title: `${rack.name}${rack.jobName ? ` (${rack.jobName})` : ''} ${locked ? 'locked for install' : 'unlocked'}`.slice(0, 300),
    body: `By ${actor.name}`, url: `/rack-builder/racks/${rack.id}`,
  });
}
