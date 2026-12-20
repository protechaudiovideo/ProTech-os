// Functions other modules call (PUR-024, PUR-005): the daily report's "to order" section and bot summaries add
// purchase requests with createPurchaseRequest; the job lifecycle reads the deposit gate with isDepositCleared.
import { proposalRelease, workRelease } from '../projects/accepted-plan';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { jobFlags, jobLifecycle, purchaseRequests, type PurchaseRequest, type PurchaseRequestSource } from '@shared/schema';
import { projects as materialsLists } from '@shared/schema/projects';
import type { Db } from '../db';
import { getBusinessRules } from '../rules/store';
import { loadJob } from './context';
import { timingFor } from './shortage';
import { routeLine, vendorDef } from './vendors';

export interface NewPurchaseRequest {
  /** projects.projects.id (the job's materials list); null = not for a job ("Business Expenses"). */
  projectId?: string | null;
  itemName: string;
  quantity: number;
  brand?: string | null;
  partNumber?: string | null;
  unitCostCents?: number | null;
  vendor?: string | null;
  note?: string | null;
  isSundry?: boolean;
  source?: Exclude<PurchaseRequestSource, 'shortage'>;
  /** Who asked: their name and role key (admin, project_manager, technician, bot). Requests from a technician
   *  arrive "flagged" and wait for Mike or Ben (D-39). */
  requestedBy: { userId?: string | null; name: string; role: string };
}

export async function createPurchaseRequest(db: Db, input: NewPurchaseRequest): Promise<PurchaseRequest> {
  const job = input.projectId ? await loadJob(db, input.projectId) : null;
  if (input.projectId && !job) throw new Error('That job does not exist.');
  const rules = await getBusinessRules(db);
  const route = routeLine({ itemName: input.itemName, brand: input.brand, partNumber: input.partNumber, vendor: input.vendor }, rules);
  const flagged = input.requestedBy.role === 'technician';
  const [row] = await db.insert(purchaseRequests).values({
    projectId: job?.projectId ?? null, coreProjectId: job?.coreProjectId ?? null, source: input.source ?? (flagged ? 'technician' : 'manual'),
    status: flagged ? 'flagged' : 'open', itemName: input.itemName.trim(), brand: input.brand ?? null, partNumber: input.partNumber ?? null,
    quantity: Math.max(1, Math.floor(input.quantity)), unitCostCents: input.unitCostCents ?? null, isSundry: input.isSundry ?? true,
    vendor: input.vendor ? vendorDef(input.vendor)?.name ?? input.vendor : route.vendor, note: input.note ?? null,
    neededBy: job ? timingFor(job.installDate, rules).orderBy : null,
    requestedById: input.requestedBy.userId ?? null, requestedByName: input.requestedBy.name, requestedByRole: input.requestedBy.role,
  }).returning();
  return row!;
}

/** The manual "deposit cleared" gate (until invoicing exists): by materials list id, or by CRM job id (any of its lists). */
export async function isDepositCleared(db: Db, id: { projectId?: string; coreProjectId?: string }): Promise<boolean> {
  if (id.projectId) {
    const release = await workRelease(db, id.projectId);
    if (release) return release === 'released';
    const [f] = await db.select().from(jobFlags).where(and(eq(jobFlags.projectId, id.projectId), isNotNull(jobFlags.depositClearedAt)));
    if (f) return true;
    const [list] = await db.select({ core: materialsLists.coreProjectId }).from(materialsLists).where(eq(materialsLists.id, id.projectId));
    return list?.core ? depositConfirmedOnJob(db, list.core) : false;
  }
  if (id.coreProjectId) {
    const [gate] = (await db.execute(sql`select bool_and(${proposalRelease(sql`p.id`)} = 'released') as cleared
      from projects.projects p where p.core_project_id = ${id.coreProjectId}`)).rows;
    if (gate?.cleared != null) return gate.cleared === true;
    const rows = await db.select({ f: jobFlags.depositClearedAt }).from(materialsLists)
      .innerJoin(jobFlags, eq(jobFlags.projectId, materialsLists.id)).where(eq(materialsLists.coreProjectId, id.coreProjectId));
    if (rows.some((r) => !!r.f)) return true;
    return depositConfirmedOnJob(db, id.coreProjectId);
  }
  return false;
}

/** The job page's "Deposit cleared" stage, confirmed by a person (job lifecycle), counts too: one flag for both. */
async function depositConfirmedOnJob(db: Db, coreProjectId: string): Promise<boolean> {
  const [life] = await db.select({ c: jobLifecycle.stageConfirmations }).from(jobLifecycle).where(eq(jobLifecycle.jobId, coreProjectId));
  return !!life?.c?.deposit_cleared;
}
