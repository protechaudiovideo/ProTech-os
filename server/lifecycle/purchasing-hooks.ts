// The seam between the job lifecycle and Purchasing (plan 5.4 / 5.5 / 5.6; LIF-070..072).
//
// Purchasing is built in parallel. Until the lead wires it in, the lifecycle uses this small interface:
//
//   1. createPurchaseRequest(db, input)      lifecycle → purchasing
//      The daily report's "To order" section (and the phone "My day" report) call this. The default
//      implementation stores the request in core.lifecycle_purchase_requests (deduplicated by dedupeKey).
//      Technicians have no purchasing (D-39): a technician's request is stored as "needed" (a flag Mike or Ben
//      converts); a project manager's or admin's as "requested".
//      To wire Purchasing: call setPurchasingHooks({ createPurchaseRequest: <purchasing's function> }) once at
//      start-up (e.g. in server/purchasing/index.ts), and optionally hand over the stored rows
//      (listStoredPurchaseRequests + markHandedOff).
//
//   2. onOrderOutsideScope(db, input)         purchasing → lifecycle
//      Purchasing calls this when an order line is not in the job's accepted scope. It adds the line to the
//      job's rolling change-order draft, once per orderLineRef (no catch-all "extra parts" line).
//
// Nothing here orders, pays or sends anything.
import { and, eq, isNull } from 'drizzle-orm';
import { lifecyclePurchaseRequests } from '@shared/schema';
import { normText } from '@shared/lifecycle';
import type { Db } from '../db';
import { addChangeOrderItem } from './change-orders';

export interface PurchaseRequestInput {
  jobId: string | null;
  description: string;
  quantity: number;
  note?: string | null;
  /** Where it came from: daily_report | my_day | office. */
  source: string;
  /** e.g. the daily report id + line number. */
  sourceRef?: string | null;
  /** Same key is stored once. Defaults to job + source + normalised description. */
  dedupeKey?: string | null;
  requestedBy: { userId: string | null; name: string; /** true for technicians (no purchasing, D-39) */ fieldOnly: boolean };
}

export interface PurchaseRequestResult {
  id: string;
  /** requested | needed (a technician's flag) */
  status: 'requested' | 'needed';
  deduped: boolean;
  /** Which implementation stored it. */
  system: 'lifecycle' | 'purchasing';
}

export interface PurchasingHooks {
  createPurchaseRequest(db: Db, input: PurchaseRequestInput): Promise<PurchaseRequestResult>;
}

/** Default: keep the request in core.lifecycle_purchase_requests. */
export const storedPurchasingHooks: PurchasingHooks = {
  async createPurchaseRequest(db, input) {
    const status = input.requestedBy.fieldOnly ? 'needed' : 'requested';
    const dedupeKey = input.dedupeKey ?? `${input.jobId ?? 'none'}:${input.source}:${normText(input.description)}:${input.sourceRef ?? ''}`;
    const [row] = await db.insert(lifecyclePurchaseRequests).values({
      jobId: input.jobId, description: input.description.trim(), quantity: input.quantity, note: input.note ?? null, status, source: input.source,
      sourceRef: input.sourceRef ?? null, dedupeKey, requestedById: input.requestedBy.userId, requestedByName: input.requestedBy.name,
    }).onConflictDoNothing().returning();
    if (row) return { id: row.id, status, deduped: false, system: 'lifecycle' };
    const [existing] = await db.select().from(lifecyclePurchaseRequests).where(eq(lifecyclePurchaseRequests.dedupeKey, dedupeKey));
    return { id: existing!.id, status: existing!.status as 'requested' | 'needed', deduped: true, system: 'lifecycle' };
  },
};

let hooks: PurchasingHooks = storedPurchasingHooks;

/** The lead wires Purchasing in here (and tests swap in fakes). Pass null to go back to the default. */
export function setPurchasingHooks(h: Partial<PurchasingHooks> | null) {
  hooks = h ? { ...storedPurchasingHooks, ...h } : storedPurchasingHooks;
}

export function createPurchaseRequest(db: Db, input: PurchaseRequestInput) {
  return hooks.createPurchaseRequest(db, input);
}

/** Requests stored by the default implementation that Purchasing has not taken over yet. */
export function listStoredPurchaseRequests(db: Db, jobId?: string) {
  return db.select().from(lifecyclePurchaseRequests)
    .where(and(isNull(lifecyclePurchaseRequests.handedOffAt), jobId ? eq(lifecyclePurchaseRequests.jobId, jobId) : undefined))
    .orderBy(lifecyclePurchaseRequests.createdAt);
}

export async function markHandedOff(db: Db, id: string, externalRef: string) {
  await db.update(lifecyclePurchaseRequests).set({ handedOffAt: new Date(), externalRef }).where(eq(lifecyclePurchaseRequests.id, id));
}

export interface OutsideScopeInput {
  jobId: string;
  description: string;
  quantity: number;
  /** Price each to bill the client (cents), when known; Ben can price it on the change order otherwise. */
  unitPriceCents?: number | null;
  /** The purchase order line (dedupe: the same line is added once). */
  orderLineRef: string;
  note?: string | null;
}

/**
 * Purchasing → lifecycle: an ordered item that is not in the accepted scope goes on the job's change-order draft
 * (plan 5.5 "orders for items not in the accepted scope are added to the draft automatically").
 */
export async function onOrderOutsideScope(db: Db, input: OutsideScopeInput) {
  return addChangeOrderItem(db, {
    jobId: input.jobId, kind: 'equipment', description: input.description, quantity: input.quantity, unitPriceCents: input.unitPriceCents ?? null,
    note: input.note ?? 'Ordered, not in the accepted scope', source: 'purchasing', sourceRef: input.orderLineRef, dedupeKey: `order-line:${input.orderLineRef}`,
    by: { userId: null, name: 'Purchasing' },
  });
}
