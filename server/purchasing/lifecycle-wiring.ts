// Wires the job lifecycle's purchasing seam (server/lifecycle/purchasing-hooks.ts) to Purchasing: a daily report's
// "to order" line (or a phone request) becomes a Purchasing request on the job's materials list. The lifecycle's
// own store still dedupes first, so a report saved twice asks once; the stored row is marked handed off.
// A job with no materials list yet keeps the request in the lifecycle store (shown on the job) until one exists.
import { eq } from 'drizzle-orm';
import { projects as materialsLists } from '@shared/schema/projects';
import { markHandedOff, setPurchasingHooks, storedPurchasingHooks } from '../lifecycle/purchasing-hooks';
import { createPurchaseRequest } from './requests';

setPurchasingHooks({
  async createPurchaseRequest(db, input) {
    const stored = await storedPurchasingHooks.createPurchaseRequest(db, input);
    if (stored.deduped) return stored;
    let projectId: string | null = null;
    if (input.jobId) {
      const [list] = await db.select({ id: materialsLists.id }).from(materialsLists).where(eq(materialsLists.coreProjectId, input.jobId)).limit(1);
      if (!list) return stored;
      projectId = list.id;
    }
    const req = await createPurchaseRequest(db, {
      issueRef: input.source==='daily_report' && input.sourceRef ? String(input.sourceRef) : null,
      projectId, itemName: input.description, quantity: input.quantity, note: input.note ?? null,
      source: input.source === 'daily_report' ? 'daily_report' : input.requestedBy.fieldOnly ? 'technician' : 'manual',
      requestedBy: { userId: input.requestedBy.userId, name: input.requestedBy.name, role: input.requestedBy.fieldOnly ? 'technician' : 'project_manager' },
    });
    await markHandedOff(db, stored.id, req.id);
    return { id: req.id, status: stored.status, deduped: false, system: 'purchasing' };
  },
});
