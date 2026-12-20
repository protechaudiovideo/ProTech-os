import type { Request } from 'express';
import { notifyRackLock } from '../../today/alerts';
import { getDb } from '../../db';
import type { RackView } from './racks';

/** The notification feed hears about lock changes (TOD-034); a failed notice never fails the lock. */
export async function lockNotice(req: Request, view: RackView, locked: boolean) {
  const p = req.principal;
  if (!p) return;
  await notifyRackLock(getDb(), { id: view.id, name: view.doc.rack.name || 'Rack', jobName: view.job?.name ?? view.project.name ?? null }, locked, { id: p.userId, name: p.name })
    .catch((err) => console.error('Rack Builder: lock notice failed', err instanceof Error ? err.message.slice(0, 200) : ''));
}
