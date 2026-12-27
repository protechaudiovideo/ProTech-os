import { orderCustomer, previewBasis, depositVersion,claimChecks, lockPurchaseItems, orderWindow, procurementCheck, purchaseTotal, requestScope } from './procurement';
import { lockOrder } from './fulfillment-data';
import { getOperationsOwnerId } from '../access/owner';
import { requireOwnerActor, requirePurchaseOwner } from './owner';
import { wirePurchase } from '../engineering/wire-purchase';
import { activateMaterials } from '../engineering/bench-sync';
// Prepared orders, approval and GrokBot's claim/report flow (plan 5.4 steps 3–5; D-37, D-39, D-41; PUR-030..PUR-062).
// The app builds one order per vendor per job batch, applies the approval rules, and then waits: GrokBot claims an
// approved order, places it on the vendor's site, and reports the order number, total, ship method, the cart it
// placed and proof. The app compares the report with what was approved and flags every difference for Ben.
// Status reaches the job's equipment lines (Ordered, Couriered, In Transit, NextFab, Onsite) but never Staged or
// Installed: those need a person (SPN-041).
import { isClientSupplied } from '@shared/projects/equipment-status';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  itemActivityLog, items as projectItems,
} from '@shared/schema/projects';
import {
  purchaseOrderEvents, purchaseOrderLines, purchaseOrders, purchaseRequests, roles,
  type OrderMismatch, type PurchaseOrder, type PurchaseOrderLine, type PurchaseRequest,
} from '@shared/schema';
import type { BusinessRules } from '@shared/business-rules';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { notify } from '../platform/notifications';
import { postPurchaseApprovalItem } from '../inbox/purchasing';
import { getBusinessRules } from '../rules/store';
import { blockingGates, firstNameOf, getPurchasingSettings, loadJob, todayLocal, type JobContext } from './context';
import { isAllowance, remainingRequest } from './shortage';
import { linkedDemand, requestChecks } from './queue-reads';
import { productCheckHold } from '@shared/product-checks';
import { modelKey, type ModelDifference } from './product-check-data';
import { holdReportedModels } from './reported-models';
import { paymentNoteFor, poNameFor, routeLine, shipToFor, stockOnlyHold, vendorDef } from './vendors';

const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const dollars = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const STATUS_LABELS: Record<string, string> = {
  prepared: 'Prepared',
  needs_approval: "Needs Ben's approval",
  approved: 'Approved',
  claimed: 'Claimed by GrokBot',
  placed: 'Placed',
  shipped: 'Shipped',
  partial: 'Partly received',
  received: 'Received',
  failed: 'GrokBot could not place it',
  declined: 'Declined',
  cancelled: 'Cancelled',
};
/** Orders still in play (for "open orders", date moves and the Today card). */
export const OPEN_ORDER_STATUSES = ['prepared', 'needs_approval', 'approved', 'claimed', 'placed', 'shipped', 'partial', 'failed'] as const;

export interface Actor { name: string; kind: 'person' | 'bot' | 'system' | 'email' | 'carrier'; userId?: string | null }

export function actorOf(p: Principal): Actor {
  return p.via === 'token' ? { name: p.tokenName ? `${p.tokenName} (bot)` : `${p.name} (bot)`, kind: 'bot', userId: p.userId } : { name: p.name, kind: 'person', userId: p.userId };
}

/** admin | project_manager | technician | bot | <role key>: who asked, for the approval rules (D-41). */
export async function requesterRole(db: Db, p: Principal): Promise<string> {
  if (p.via === 'token') return 'bot';
  if (p.isAdmin) return 'admin';
  const [r] = await db.select({ key: roles.key }).from(roles).where(eq(roles.id, p.roleId));
  return r?.key ?? 'other';
}

export async function addEvent(db: Db, orderId: string, kind: string, actor: Actor, summary: string, data?: unknown) {
  await db.insert(purchaseOrderEvents).values({ orderId, kind, actorKind: actor.kind, actorName: actor.name, summary, data: data ?? null });
}

/** People who should hear about purchasing: admins, and (when asked) everyone with Purchasing edit. */
export async function purchasingRecipients(db: Db, opts: { editors?: boolean } = {}): Promise<string[]> {
  const rows = (await db.execute(sql`
    select u.id, r.is_admin, coalesce(o.level::text, rp.level::text, 'none') as level
    from core.users u join core.roles r on r.id = u.role_id
    left join core.role_permissions rp on rp.role_id = r.id and rp.module = 'purchasing'
    left join core.user_permission_overrides o on o.user_id = u.id and o.module = 'purchasing'
    where u.is_active = true`)).rows as Array<{ id: string; is_admin: boolean; level: string }>;
  return rows.filter((r) => r.is_admin || (opts.editors && ['edit', 'manage'].includes(r.level))).map((r) => r.id);
}

export function orderTitle(o: Pick<PurchaseOrder, 'vendor' | 'customerName' | 'jobName' | 'poName'>): string {
  return `${o.vendor} order for ${o.customerName || o.poName}${o.jobName && o.jobName !== o.customerName ? ` (${o.jobName})` : ''}`;
}

// ---------- Preparing ----------

export interface PrepareInput {
  requestIds: string[];
  /** primary = NextFab (default); site = "{FirstName}'s House". Default: site when the job needs a courier. */
  shipTo?: 'primary' | 'site';
}

export interface EarlyPurchase {
  projectId:string; actorId:string; actor:string; evidence:string; scope:string;
}
export async function planOrders(db: Db, input: PrepareInput, early?:EarlyPurchase) {
  const ids = [...new Set(input.requestIds)];
  if (!ids.length) throw badRequest('Pick at least one item to order.');
  const reqs = await db.select().from(purchaseRequests).where(inArray(purchaseRequests.id, ids));
  if (reqs.length !== ids.length) throw notFound('Some of those requests no longer exist.');
  if (early && reqs.some(r=>r.projectId!==early.projectId))
    throw conflict('Review the exact items and prices again before granting an exception.');
  if (reqs.some(r=>r.purpose==='test')) throw conflict('Use Engineering for the exact owner-approved test order.');
  const notOpen = reqs.filter((r) => r.status !== 'open');
  if (notOpen.length) throw conflict(`${notOpen.map((r) => r.itemName).join(', ')} ${notOpen.length === 1 ? 'is' : 'are'} not open to order (already on an order, waiting for review, or cancelled).`, 'not_open');
  // A linked manual request may survive after the shortage itself disappears.
  if ((await requestChecks(db, reqs)).size) throw conflict(productCheckHold, 'product_check');
  const rules = await getBusinessRules(db);
  if (reqs.some(r => routeLine(r, rules).inventoryOnly)) throw conflict(stockOnlyHold, 'stock_only');
  const noVendor = reqs.filter((r) => !r.vendor?.trim());
  if (noVendor.length) throw badRequest(`Pick a vendor for ${noVendor.map((r) => r.itemName).join(', ')}.`, 'no_vendor');

  if (reqs.some(r => isAllowance(r.itemName, rules))) throw badRequest('The extra parts allowance cannot be ordered.');
  const wire = await wirePurchase(db, reqs.flatMap(r => r.projectItemId ? [r.projectItemId] : []));
  for (const { hold } of wire.values()) if (hold) throw conflict(hold, 'measurement_required');
  const groups = new Map<string, PurchaseRequest[]>();
  for (const r of reqs) {
    const key = `${r.projectId ?? ''}|${norm(vendorDef(r.vendor)?.name ?? r.vendor)}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  // Check every job first, so nothing is created when one is blocked.
  const jobs = new Map<string, JobContext>();
  for (const r of reqs) {
    if (!r.projectId || jobs.has(r.projectId)) continue;
    const job = await loadJob(db, r.projectId);
    if (!job) throw notFound('That job no longer exists.');
    if (job.customerConflict) throw conflict('Review the original customer and job before ordering.', 'job_blocked');
    if (!job.active || !job.accepted) throw conflict(job.purchaseHold ?? 'Only active, accepted projects can be ordered.', 'job_blocked');
    jobs.set(r.projectId, job);
  }
  if (early && early.scope !== await previewBasis(db, reqs, jobs.get(early.projectId) ?? null))
    throw conflict('Review the customer, exact items and prices again before granting an exception.');
  for (const [, list] of groups) {
    const job = list[0]!.projectId ? jobs.get(list[0]!.projectId)! : null;
    if (early && job?.depositCleared) throw conflict('The deposit has cleared. Use the standard purchase review.');
    if (job && !early) {
      const blocked = blockingGates(job);
      if (blocked.length) throw conflict(`${job.jobName} can't be ordered yet: ${blocked.join('; ')}.`, 'job_blocked');
    }
  }

  // The saved cart can outlive a Projects count or a warehouse transfer.
  // Recheck stock for every linked request. Only generated requests use the automatic quantity limit.
  for (const job of jobs.values()) {
    for (const { request, line, hold } of await linkedDemand(db, job, reqs, rules)) {
      if (hold) throw conflict(hold.message, hold.code);
      if (request.source === 'shortage' && (!line || request.quantity > remainingRequest(line, request.quantity)))
        throw conflict('Confirm the equipment count in Projects and refresh To Order before preparing this cart.', 'quantity_changed');
    }
  }
  return { groups, jobs, rules };
}

/**
 * Builds one order per vendor (per job) from open requests, then runs the approval rules on each. Requests for
 * the job's own equipment lines are refused while the job is blocked (not accepted, deposit not cleared, or not
 * reconciled with D-Tools).
 */
export async function prepareOrders(db: Db, input: PrepareInput, actor: Actor): Promise<PurchaseOrder[]> {
  return prepareReviewed(db,input,actor);
}

export async function prepareReviewed(db:Db,input:PrepareInput,actor:Actor,early?:EarlyPurchase) {
  const orders=await db.transaction(async tx=>{
    const ids=[...new Set(input.requestIds)].sort();
    // Concurrent submissions serialize on the requests, in a stable order.
    const locked = await tx.select({projectItemId:purchaseRequests.projectItemId}).from(purchaseRequests).where(inArray(purchaseRequests.id,ids))
      .orderBy(asc(purchaseRequests.id)).for('update');
    await lockPurchaseItems(tx, locked);
    if (early) {
      await requireOwnerActor(tx,actor);
      if (early.actorId !== actor.userId || !early.evidence?.trim()) throw forbidden('The exception must record the owner and evidence.');
    }
    return prepareLocked(tx,input,actor,early);
  });
  for (const order of orders) {
    if (order.status==='approved') await emitOrderApproved(db,order);
  }
  return orders;
}
async function prepareLocked(db:Db,input:PrepareInput,actor:Actor,early?:EarlyPurchase) {
  const { groups, jobs, rules } = await planOrders(db, input,early);
  const created: PurchaseOrder[] = [];
  for (const [, list] of groups) {
    const job = list[0]!.projectId ? jobs.get(list[0]!.projectId)! : null;
    const vendor = vendorDef(list[0]!.vendor)?.name ?? list[0]!.vendor!.trim();
    const timing = await orderWindow(db,job,list,rules);
    const shipKind = input.shipTo ?? (timing.courier && job ? 'site' : 'primary');
    const shipTo = shipToFor(rules, shipKind, job ? { firstName: firstNameOf(job), address: job.siteAddress } : null);
    const total = purchaseTotal(list);
    const route = rules.vendorRouting.routes.find((rt) => rt.steps.some((s) => norm(s).startsWith(norm(vendor))));
    const fallbacks = route ? route.steps.filter((s) => !norm(s).startsWith(norm(vendor)) && !/inventory/i.test(s)) : [];
    const courierNote = timing.courier && job
      ? `Courier: pick up at the branch (Will Call) and courier to ${shipTo.label} by ${timing.courierBy}. Recheck everything on ${timing.recheckOn}.`
      : null;
    const [order] = await db.insert(purchaseOrders).values({
      projectId: job?.projectId ?? null,
      coreProjectId: job?.coreProjectId ?? null,
      jobName: job?.jobName ?? null,
      customerName: job?.customer?.displayName ?? job?.clientName ?? null,
      vendor,
      vendorFallbacks: fallbacks,
      vendorNote: route?.note || null,
      poName: poNameFor(rules, job?.customer ?? null, job?.clientName),
      shipToKind: shipTo.kind,
      shipToLabel: shipTo.label,
      shipToAddress: shipTo.address,
      courier: timing.courier && !!job,
      courierNote,
      paymentNote: paymentNoteFor(rules, vendor, total),
      expectedShipMethod: timing.courier && job ? 'Courier (Will Call pickup)' : 'Standard shipping',
      installDate: timing.installDate,
      reviewBasis: job ? orderCustomer(job) : null,
      earlyApproval:early && job ? {...early,scope:requestScope(list),depositVersion:await depositVersion(db,job),at:new Date().toISOString()} : null,
      orderBy: timing.orderBy,
      status: 'prepared',
      approvedTotalCents: total,
      createdById: actor.userId ?? null,
      createdByName: actor.name,
    }).returning();
    await db.insert(purchaseOrderLines).values(list.map((r, i) => ({
      orderId: order!.id, requestId: r.id, projectItemId: r.projectItemId, itemName: r.itemName, brand: r.brand, partNumber: r.partNumber,
      quantity: r.quantity, unitCostCents: r.unitCostCents, isSundry: r.isSundry, quoted: r.source === 'shortage', sortOrder: i,
    })));
    await db.update(purchaseRequests).set({ status: 'on_order', orderId: order!.id, updatedAt: new Date() }).where(inArray(purchaseRequests.id, list.map((r) => r.id)));
    await addEvent(db, order!.id, 'prepared', actor, `Prepared with ${list.length} ${list.length === 1 ? 'line' : 'lines'} for ${vendor}.`);
    if (early) await addEvent(db,order!.id,'deposit_exception',actor,'Owner approved this exact order before the deposit cleared.',{scope:requestScope(list),actorId:early.actorId});
    created.push(await submitOrder(db, order!.id, actor, [],false));
  }
  return created;
}

// ---------- Approval ----------

export interface ApprovalResult { approved: boolean; reasons: string[]; notice: boolean; basis:string }

/** Escalations need a decision. Hard holds also require the source to be corrected,
 * even after a human approval. The same checks run again at claim and checkout. */
export async function evaluateApproval(db: Db, order: PurchaseOrder, lines: PurchaseOrderLine[], extraReasons: string[] = []): Promise<ApprovalResult> {
  const check=await procurementCheck(db,order,lines);
  const reasons=[...new Set([...extraReasons,...check.holds,...check.reviews])];
  return {approved:reasons.length===0,reasons,notice:check.notice,basis:check.basis};
}

/**
 * Asks Ben to approve an order. The approvals inbox (plan 5.2, built separately) will wire into this one function:
 * today it marks the order "Needs Ben's approval", records it, and notifies the company owner (once per order).
 * Ben answers on the Purchasing screens (decidePurchaseApproval). Never sends anything outside the app.
 */
export async function requestPurchaseApproval(db: Db, order: PurchaseOrder): Promise<{ status: 'pending'; notified: number }> {
  if (order.status !== 'needs_approval') {
    await db.update(purchaseOrders).set({ status: 'needs_approval', updatedAt: new Date() }).where(eq(purchaseOrders.id, order.id));
  }
  const ownerId = await getOperationsOwnerId(db);
  const reasons = order.approvalReasons.length ? order.approvalReasons.join(' ') : 'It needs your yes.';
  const notified = await notify(db, {
    userIds: ownerId ? [ownerId] : [], module: 'purchasing', kind: 'purchase_approval',
    title: `Approve ${orderTitle(order)}?`, body: reasons, url: `/purchasing/orders/${order.id}`,
    data: { orderId: order.id }, dedupeKey: `purchasing:approval:${order.id}:${order.updatedAt.getTime()}`,
  });
  // The approvals inbox (plan 5.2, TOD-026): Ben answers there or here; either settles both.
  await postPurchaseApprovalItem(db, order);
  return { status: 'pending', notified };
}

// ---------- Order approved (AUT-020) ----------
// Called once an order becomes Approved (by the purchase rules or by Ben). The automations module listens here to
// tell GrokBot right away. Listener errors are logged, never thrown: the approval is already saved.
type ApprovedListener = (db: Db, order: PurchaseOrder) => Promise<void> | void;
const approvedListeners = new Set<ApprovedListener>();
export function onOrderApproved(fn: ApprovedListener): () => void {
  approvedListeners.add(fn);
  return () => approvedListeners.delete(fn);
}
async function emitOrderApproved(db: Db, order: PurchaseOrder) {
  for (const fn of approvedListeners) {
    try {
      await fn(db, order);
    } catch (err) {
      console.error('[purchasing] onOrderApproved listener failed', err instanceof Error ? err.message : err);
    }
  }
}

/** Runs the approval rules on a prepared order: approved (ready for GrokBot) or waiting for Ben. */
export async function submitOrder(db: Db, orderId: string, actor: Actor, extraReasons: string[] = [],emit=true): Promise<PurchaseOrder> {
  const order = await getOrderRow(db, orderId);
  if (!['prepared', 'needs_approval', 'claimed', 'failed','approved'].includes(order.status)) throw conflict('This order is past approval.', 'bad_status');
  const lines = await orderLines(db, orderId);
  if (!lines.length) throw badRequest('The order has no lines.');
  // Initial preparation already owns these locks. Retrying or changing an
  // existing order must also serialize with a check opened during the action.
  if (order.status !== 'prepared') await lockPurchaseItems(db, lines);
  const result = await evaluateApproval(db, order, lines, extraReasons);
  const now = new Date();
  const clearClaim = { claimedBy: null, claimedByName: null, claimedAt: null, claimExpiresAt: null };
  if (result.approved) {
    const [row] = await db.update(purchaseOrders).set({
      status: 'approved', reviewBasis:result.basis, approvalReasons: [], approvalNotice: result.notice, approvedAt: now, approvedByName: 'Automatic (purchase rules)', approvedAuto: true, updatedAt: now, ...clearClaim,
    }).where(and(eq(purchaseOrders.id,orderId),eq(purchaseOrders.status,order.status))).returning();
    if (!row) throw conflict('The order changed. Refresh and review it again.');
    await addEvent(db, orderId, 'approved', { name: 'Purchase rules', kind: 'system' }, result.notice ? 'Approved by the purchase rules (named items under the notice limit; Ben was told).' : 'Approved by the purchase rules: every gate passed.');
    if (result.notice) {
      await notify(db, { userIds: await purchasingRecipients(db), module: 'purchasing', kind: 'purchase_notice', title: `FYI: ${orderTitle(row!)} was approved`, body: 'Named items under the notice limit.', url: `/purchasing/orders/${orderId}`, dedupeKey: `purchasing:notice:${orderId}` });
    }
    if (emit) await emitOrderApproved(db, row!);
    return row!;
  }
  const [row] = await db.update(purchaseOrders).set({ status: 'needs_approval', reviewBasis:result.basis, approvalReasons: result.reasons, approvalNotice: false, approvedAt: null, approvedByName: null, approvedAuto: false, updatedAt: now, ...clearClaim })
    .where(and(eq(purchaseOrders.id, orderId),eq(purchaseOrders.status,order.status))).returning();
  if (!row) throw conflict('The order changed. Refresh and review it again.');
  await addEvent(db, orderId, 'approval_requested', actor, `Needs Ben's approval: ${result.reasons.join(' ')}`);
  await requestPurchaseApproval(db, row!);
  return row!;
}

/** The same owner decision applies from Purchasing, Inbox or Mission Control. */
export async function decidePurchaseApproval(db: Db, orderId: string, decision: 'approve' | 'decline', actor: Actor, note?: string | null): Promise<PurchaseOrder> {
  const result=await db.transaction(async tx=>{
    await lockOrder(tx,orderId);
    await requireOwnerActor(tx,actor);
    return decidePurchaseApprovalLocked(tx,orderId,decision,actor,note);
  });
  if (result.status==='approved') await emitOrderApproved(db,result);
  return result;
}

async function decidePurchaseApprovalLocked(db: Db, orderId: string, decision: 'approve' | 'decline', actor: Actor, note?: string | null): Promise<PurchaseOrder> {
  const order = await getOrderRow(db, orderId);
  if (order.status !== 'needs_approval') throw conflict('This order is not waiting for approval.', 'bad_status');
  const check=decision==='approve' ? await procurementCheck(db,order,await orderLines(db,orderId),true) : null;
  if (check?.holds.length) throw conflict(check.holds.join(' '),'job_blocked');
  if (check && (order.reviewBasis || check.hasProductCheck) && order.reviewBasis!==check.basis) throw conflict('Refresh the approval after the scope, issue or timing changed.');
  const now = new Date();
  const [row] = await db.update(purchaseOrders).set(decision === 'approve'
    ? { status: 'approved', reviewBasis:check!.basis, approvedAt: now, approvedByName: actor.name, approvedAuto: false, decisionNote: note ?? null, updatedAt: now }
    : { status: 'declined', declinedAt: now, declinedByName: actor.name, decisionNote: note ?? null, updatedAt: now })
    .where(and(eq(purchaseOrders.id, orderId), eq(purchaseOrders.status, 'needs_approval'))).returning();
  if (!row) throw conflict('Someone else answered first.', 'bad_status');
  await addEvent(db, orderId, decision === 'approve' ? 'approved' : 'declined', actor, `${decision === 'approve' ? 'Approved' : 'Declined'} by ${actor.name}${note ? `: ${note}` : '.'}`, {actorId:actor.userId});
  if (decision === 'decline') {
    // The lines go back on the to-order list.
    await db.update(purchaseRequests).set({ status: 'open', orderId: null, updatedAt: now }).where(eq(purchaseRequests.orderId, orderId));
  }
  return row;
}

// ---------- GrokBot: claim and report ----------

export interface Claimant { key: string; name: string; userId?: string }

export function claimantOf(p: Principal): Claimant {
  return { key: p.tokenId ? `token:${p.tokenId}` : `user:${p.userId}`, name: p.tokenName ?? p.name, userId: p.userId };
}

// A claim grants exactly one checkout attempt. Expiry, including expiry
// during a timeout, cannot prove a remote cart was never submitted.
export async function readyOrders(db:Db,_claimant:Claimant): Promise<PurchaseOrder[]> {
  const ready:PurchaseOrder[]=[];
  const candidates=await db.select().from(purchaseOrders).where(eq(purchaseOrders.status,'approved'))
    .orderBy(asc(purchaseOrders.orderBy),asc(purchaseOrders.createdAt));
  for (const order of candidates) {
    const {holds}=await claimChecks(db,order,await orderLines(db,order.id));
    if (!holds.length) ready.push(order);
    if (ready.length===50) break;
  }
  return ready;
}

export async function claimOrder(db: Db, orderId: string, claimant: Claimant): Promise<PurchaseOrder> {
  return db.transaction(async tx=>{
    await lockOrder(tx,orderId);
    const order=await getOrderRow(tx,orderId);
    if (order.status==='claimed') throw conflict('Already claimed. Check the existing vendor result before trying again.', 'already_claimed');
    if (order.status!=='approved') throw conflict("This order can't be claimed. Only approved orders can be placed.",'not_approved');
    const {holds}=await claimChecks(tx,order,await orderLines(tx,orderId),true);
    if (holds.length) throw conflict(holds.join(' '),'job_blocked');
    const settings=await getPurchasingSettings(tx);
    const now=new Date();
    const [row]=await tx.update(purchaseOrders).set({
      status:'claimed',claimedBy:claimant.key,claimedByName:claimant.name,claimedAt:now,
      claimExpiresAt:new Date(now.getTime()+settings.claimMinutes*60_000),updatedAt:now,
    }).where(and(eq(purchaseOrders.id,orderId),eq(purchaseOrders.status,'approved'))).returning();
    if (!row) throw conflict('Already claimed. Check the existing order.','already_claimed');
    await addEvent(tx,orderId,'claimed',{name:claimant.name,kind:'bot'},'Claimed once. Check the complete cart before vendor checkout.');
    return row;
  });
}

function requireClaim(order: PurchaseOrder, claimant: Claimant) {
  if (order.status !== 'claimed' || order.claimedBy !== claimant.key) {
    throw conflict(order.status === 'claimed' ? 'Another bot holds this order.' : `Claim the order first (it is "${STATUS_LABELS[order.status] ?? order.status}").`, 'not_claimed');
  }
}

export interface ReportedLine { lineId?: string; partNumber?: string | null; name: string; quantity: number; unitPriceCents?: number | null; substituteFor?: string | null }

export interface PlacedReport {
  vendorOrderNumber: string;
  totalCents: number;
  shipMethod: string;
  lines: ReportedLine[];
  confirmationText?: string | null;
  confirmationUrl?: string | null;
  confirmationFileId?: string | null;
  tracking?: Array<{ number: string; carrier?: string | null }>;
}

const COURIER_RE = /courier|will ?call|pick ?up|pickup|branch/i;
const EXPEDITED_RE = /overnight|next[- ]day|2nd[- ]day|second[- ]day|two[- ]day|express|priority|air/i;

// Match structured evidence before any legacy text-based accounting. Reserve
// explicit IDs first, then exact, unique original SKUs. Infer one remaining
// pair only on a complete, unambiguous receipt. Never use display names here.
function receiptLinks(lines: Pick<PurchaseOrderLine, 'id' | 'partNumber' | 'quantity'>[], report: Pick<PlacedReport, 'lines' | 'totalCents'>) {
  const links = new Map<ReportedLine, string>();
  const reserved = new Set<string>();
  for (const r of report.lines) {
    if (!r.lineId) continue;
    reserved.add(r.lineId);
    if (report.lines.filter(other => other.lineId === r.lineId).length === 1 && lines.some(l => l.id === r.lineId))
      links.set(r, r.lineId);
  }
  const candidates = report.lines.filter(r => !r.lineId);
  const sku = (r: ReportedLine) => modelKey(r.substituteFor || r.partNumber);
  for (const r of candidates) {
    const code = sku(r);
    if (!code || candidates.filter(other => sku(other) === code).length !== 1) continue;
    const matched = lines.filter(l => !reserved.has(l.id) && modelKey(l.partNumber) === code);
    if (matched.length !== 1) continue;
    links.set(r, matched[0]!.id);
    reserved.add(matched[0]!.id);
  }
  const left = lines.filter(l => !reserved.has(l.id));
  const unknown = report.lines.filter(r => !links.has(r));
  if (left.length === 1 && unknown.length === 1 && lines.length === report.lines.length) {
    const row = unknown[0]!;
    const line = left[0]!;
    if (!row.lineId && modelKey(line.partNumber) && modelKey(row.partNumber) &&
        row.quantity > 0 && (row.unitPriceCents ?? report.totalCents) > 0 &&
        (lines.length === 1 || report.lines.every(r => {
          const target = r === row ? line : lines.find(l => l.id === links.get(r));
          return target && r.quantity === target.quantity && (r.lineId ||
            report.lines.filter(other => modelKey(other.partNumber) === modelKey(r.partNumber)).length === 1);
        }))) {
      links.set(row, line.id);
      reserved.add(line.id);
    }
  }
  return {links, reserved};
}

/** Compares GrokBot's report with the approved order (PUR-052). Money differences carry money: true. */
export function compareReport(order: Pick<PurchaseOrder, 'courier' | 'approvedTotalCents'>, lines: Array<Pick<PurchaseOrderLine, 'id' | 'itemName' | 'partNumber' | 'quantity' | 'unitCostCents'>>, report: Pick<PlacedReport, 'lines' | 'shipMethod' | 'totalCents'>, tolerancePercent: number):
  { mismatches: OrderMismatch[]; placed: Map<string, { quantity: number; unitPriceCents: number | null }>; models: ModelDifference[] } {
  const mismatches: OrderMismatch[] = [];
  const models: ModelDifference[] = [];
  const placed = new Map<string, { quantity: number; unitPriceCents: number | null }>();
  const remaining = [...lines];
  const key = (s: unknown) => norm(s).replace(/[^a-z0-9]/g, '');
  const {links, reserved} = receiptLinks(lines, report);
  for (const r of report.lines) {
    if (r.substituteFor) {
      mismatches.push({ kind: 'substitution', message: `Substitution: ${r.name} instead of ${r.substituteFor}. Substitutions need Ben.` });
    }
    const reported = modelKey(r.partNumber);
    const linked = links.get(r);
    // A partial receipt can contain one of two identical items in different
    // rooms. Keep its evidence on the order and never put it on the first
    // available project line just because it sorted first.
    const available = linked || r.lineId ? [] : remaining.filter(l => !reserved.has(l.id));
    const byModel = reported ? available.filter(l => modelKey(l.partNumber) === reported) : [];
    const possible = byModel.length ? byModel : available.filter(l =>
      (r.substituteFor && (key(l.partNumber) === key(r.substituteFor) || key(l.itemName) === key(r.substituteFor)))
      || key(l.itemName) === key(r.name));
    const idx = linked ? remaining.findIndex(l => l.id === linked)
      : possible.length === 1 ? remaining.indexOf(possible[0]!) : -1;
    if (idx < 0) {
      mismatches.push({ kind: 'extra_line', message: `Extra line not on the approved order: ${r.quantity} × ${r.name}${r.partNumber ? ` (${r.partNumber})` : ''}.` });
      continue;
    }
    const line = remaining.splice(idx, 1)[0]!;
    if (r.lineId && !reported && modelKey(line.partNumber)) {
      mismatches.push({kind:'other',message:`Check the supplier model for ${line.itemName}. The receipt did not include it.`});
    }
    if (reported && modelKey(line.partNumber) && reported !== modelKey(line.partNumber)) {
      if (!r.substituteFor) mismatches.push({kind:'substitution', message:`${line.itemName} has a different model. Review ${r.partNumber} against ${line.partNumber}.`});
      // Legacy names are useful for financial review but never evidence of
      // which project's carton is wrong.
      if (linked && r.quantity > 0)
        models.push({lineId: line.id, expected: line.partNumber!, observed: r.partNumber!, quantity: r.quantity});
    }
    placed.set(line.id, { quantity: r.quantity, unitPriceCents: r.unitPriceCents ?? null });
    if (r.quantity !== line.quantity) mismatches.push({ kind: 'quantity', message: `${line.itemName}: ${r.quantity} placed, ${line.quantity} approved.` });
    if (r.unitPriceCents != null && line.unitCostCents != null && r.unitPriceCents > line.unitCostCents) {
      mismatches.push({ kind: 'price', money: true, message: `${line.itemName}: ${dollars(r.unitPriceCents)} each, expected ${dollars(line.unitCostCents)}.` });
    }
  }
  for (const l of remaining) mismatches.push({ kind: 'missing_line', message: `Not in the placed cart: ${l.quantity} × ${l.itemName}.` });
  if (order.courier && !COURIER_RE.test(report.shipMethod)) {
    mismatches.push({ kind: 'ship_method', message: `Ship method "${report.shipMethod}" but this order was approved for courier (Will Call pickup).` });
  } else if (!order.courier && EXPEDITED_RE.test(report.shipMethod)) {
    mismatches.push({ kind: 'ship_method', message: `Ship method "${report.shipMethod}": expedited shipping was not approved.` });
  }
  if (order.approvedTotalCents && order.approvedTotalCents > 0 && report.totalCents > order.approvedTotalCents * (1 + tolerancePercent / 100)) {
    mismatches.push({ kind: 'total', money: true, message: `Placed total ${dollars(report.totalCents)} is over the approved ${dollars(order.approvedTotalCents)} by more than ${tolerancePercent}%.` });
  }
  return { mismatches, placed, models };
}

export async function reportPlaced(db: Db, orderId: string, claimant: Claimant, report: PlacedReport): Promise<{ order: PurchaseOrder; mismatches: OrderMismatch[] }> {
  return db.transaction(async tx=>{
    await lockOrder(tx,orderId);
    return placeLocked(tx,orderId,claimant,report);
  });
}

// Only a signed-in owner can attach an already-confirmed receipt to an
// uncertain claim if the original claimant cannot report. The same row lock,
// one-time placement checks and mismatch review apply. This cannot send a cart.
export async function recordExistingReceipt(db:Db,orderId:string,principal:Principal,report:PlacedReport,expectedUpdatedAt?:string) {
  await lockOrder(db,orderId);
  await requirePurchaseOwner(db,principal);
  const order=await getOrderRow(db,orderId);
  if (order.status!=='claimed' || (!order.uncertainAt && order.claimExpiresAt && order.claimExpiresAt>new Date()))
    throw conflict('Only an uncertain purchase can be reconciled with a receipt.');
  const linked = report.lines.flatMap(l => l.lineId ? [l.lineId] : []);
  if ((expectedUpdatedAt && order.updatedAt.getTime() !== Date.parse(expectedUpdatedAt)) ||
      new Set(linked).size !== linked.length ||
      (linked.length && (await orderLines(db, orderId)).filter(l => linked.includes(l.id)).length !== linked.length))
    throw conflict('The order or receipt line changed. Reopen the order and check the receipt again.', 'stale');
  return placeLocked(db,orderId,{key:order.claimedBy??'',name:principal.name},report,actorOf(principal));
}

async function placeLocked(db:Db,orderId:string,claimant:Claimant,report:PlacedReport,recorder?:Actor) {
  const order = await getOrderRow(db, orderId);
  if (!recorder) requireClaim(order, claimant);
  if (!report.confirmationText?.trim() && !report.confirmationUrl?.trim() && !report.confirmationFileId) {
    throw badRequest('Proof is required: the vendor confirmation text, its link, or an attachment.', 'proof_required');
  }
  const settings = await getPurchasingSettings(db);
  const lines = await orderLines(db, orderId);
  const { mismatches, placed, models } = compareReport(order, lines, report, settings.totalTolerancePercent);
  // Evidence must still be recorded when a gate closes after external submission.
  const {holds}=await claimChecks(db,order,lines,models.length>0);
  if (holds.length || order.uncertainAt || !order.claimExpiresAt || order.claimExpiresAt<=new Date())
    mismatches.push({kind:'other',message:'Reconcile this vendor result. Clearance or the claim changed before confirmation.'});
  const now = new Date();
  const actor: Actor = recorder ?? { name: claimant.name, kind: 'bot' };
  const [row] = await db.update(purchaseOrders).set({
    status: 'placed', uncertainAt:null,uncertainReason:null,vendorOrderNumber: report.vendorOrderNumber.trim(), placedTotalCents: report.totalCents, shipMethod: report.shipMethod,
    confirmationText: report.confirmationText?.slice(0, 20_000) ?? null, confirmationUrl: report.confirmationUrl ?? null, confirmationFileId: report.confirmationFileId ?? null,
    placedAt: now, placedByName: recorder ? order.claimedByName : claimant.name, claimExpiresAt: null,
    mismatches: [...order.mismatches, ...mismatches], mismatchStatus: mismatches.length || order.mismatchStatus === 'open' ? 'open' : 'none', updatedAt: now,
  }).where(eq(purchaseOrders.id, orderId)).returning();
  for (const l of lines) {
    const p = placed.get(l.id);
    await db.update(purchaseOrderLines).set({ placedQuantity: p?.quantity ?? 0, placedUnitCostCents: p?.unitPriceCents ?? null }).where(eq(purchaseOrderLines.id, l.id));
  }
  await addEvent(db, orderId, 'placed', actor, `${recorder?'Existing receipt recorded by':'Placed by'} ${claimant.name}: vendor order ${report.vendorOrderNumber}, ship method ${report.shipMethod}.`, {
    totalCents: report.totalCents, lines: report.lines, confirmationUrl: report.confirmationUrl ?? null, hasText: !!report.confirmationText, fileId: report.confirmationFileId ?? null,
  });
  // The job's equipment lines: ordered quantity and status (never Staged or Installed).
  await applyToProjectLines(db, row!, lines.map((l) => ({ line: l, qty: placed.get(l.id)?.quantity ?? 0 })), order.courier ? 'Couriered' : 'Ordered', actor, { addOrdered: true });
  await holdReportedModels(db, order, lines, models, recorder?.userId ?? claimant.userId);
  if (mismatches.length) await flagMismatches(db, row!, mismatches);
  // Items outside the job's accepted scope go on the job's rolling change-order draft (plan 5.5): once per order
  // line, unpriced (the client price is set on the change order), never sundries.
  if (row!.coreProjectId) {
    const { onOrderOutsideScope } = await import('../lifecycle/purchasing-hooks');
    for (const l of lines) {
      const qty = placed.get(l.id)?.quantity ?? 0;
      if (l.quoted || l.isSundry || qty <= 0) continue;
      await onOrderOutsideScope(db, { jobId: row!.coreProjectId, description: [l.brand, l.partNumber || l.itemName].filter(Boolean).join(' ') || l.itemName, quantity: qty, orderLineRef: l.id })
        .catch((err: unknown) => console.error('[purchasing] change-order add failed', err instanceof Error ? err.message : err));
    }
  }
  if (report.tracking?.length) {
    const { addShipment } = await import('./tracking');
    for (const t of report.tracking) await addShipment(db, row!.id, t.number, t.carrier ?? null, 'grokbot', actor);
  }
  return { order: await getOrderRow(db, orderId), mismatches };
}

type CheckoutFailure = { reason: string; uncertain: boolean; confirmedNotSubmitted?: true };

export async function reportFailed(
  db: Db, orderId: string, claimant: Claimant, reason: string, uncertain = false, confirmedNotSubmitted?: true,
): Promise<PurchaseOrder> {
  return db.transaction(async tx => {
    await lockOrder(tx, orderId);
    return failLocked(tx, orderId, claimant, { reason, uncertain, confirmedNotSubmitted });
  });
}
async function failLocked(db: Db, orderId: string, claimant: Claimant, report: CheckoutFailure) {
  const order = await getOrderRow(db, orderId);
  requireClaim(order, claimant);
  const { reason, uncertain, confirmedNotSubmitted } = report;
  const now = new Date();
  // A missing result cannot establish that submission never happened. Even an
  // explicit confirmation cannot clear a timeout, expired claim or prior hold.
  const ambiguous = /timed? ?out|unknown|uncertain|unclear|lost (?:the )?connection|after submit|no response/i.test(reason)
    || /\b(?:missing|no|lost) (?:vendor |supplier |order )?(?:confirmation|receipt)\b|\b(?:receipt|confirmation) (?:is )?(?:missing|lost|not received)\b/i.test(reason);
  if (confirmedNotSubmitted !== true || order.uncertainAt || uncertain || !order.claimExpiresAt || order.claimExpiresAt <= now || ambiguous) {
    if (order.uncertainAt) return order;
    const [held]=await db.update(purchaseOrders).set({uncertainAt:now,uncertainReason:reason,updatedAt:now}).where(eq(purchaseOrders.id,orderId)).returning();
    await addEvent(db,orderId,'checkout_unknown',{name:claimant.name,kind:'bot'},'Vendor submission uncertain. Reconcile before another checkout.');
    await notify(db,{userIds:await purchasingRecipients(db),module:'purchasing',kind:'purchase_mismatch',
      title:orderTitle(order)+' needs a vendor check',body:'Do not retry. Confirm whether the vendor accepted the original order.',
      url:'/purchasing/orders/'+order.id,dedupeKey:'purchasing:uncertain:'+order.id+':'+order.claimedAt?.getTime()});
    return held!;
  }
  const [row] = await db.update(purchaseOrders).set({ status: 'failed', failureReason: reason, claimExpiresAt: null, updatedAt: now }).where(eq(purchaseOrders.id, orderId)).returning();
  await addEvent(db, orderId, 'failed', { name: claimant.name, kind: 'bot' }, 'Buyer confirmed no submission to the vendor.', { confirmedNotSubmitted: true });
  // Failure text can include checkout prices or private vendor links. The
  // detailed reason remains on the order behind its line visibility checks.
  await notify(db, {
    userIds: await purchasingRecipients(db, { editors: true }), module: 'purchasing', kind: 'purchase_failed',
    title: `GrokBot could not place ${orderTitle(row!)}`, body: 'Review the failed checkout in Purchasing.', url: `/purchasing/orders/${orderId}`, dedupeKey: `purchasing:failed:${orderId}:${now.getTime()}`,
  });
  return row!;
}

export const CHANGE_KINDS = ['substitution', 'backordered', 'call_for_price', 'price_change', 'quantity', 'ship_method', 'other'] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];
const CHANGE_LABELS: Record<ChangeKind, string> = {
  substitution: 'Substitution', backordered: 'Backordered', call_for_price: 'Shows "Call" instead of a price', price_change: 'Price changed', quantity: 'Quantity', ship_method: 'Ship method', other: 'Change',
};

/**
 * GrokBot found something different at the vendor. Before the order is placed it goes back to Ben with the reasons
 * (substitutions, backorders and "Call" items are never bought without him); after it was placed the difference
 * is flagged on the order.
 */
export async function reportChanged(db: Db, orderId: string, claimant: Claimant, changes: Array<{ kind: ChangeKind; item?: string | null; detail: string }>): Promise<PurchaseOrder> {
  const result=await db.transaction(async tx=>{
    await lockOrder(tx,orderId);
    return reportChangedLocked(tx,orderId,claimant,changes);
  });
  return result;
}

async function reportChangedLocked(db: Db, orderId: string, claimant: Claimant, changes: Array<{ kind: ChangeKind; item?: string | null; detail: string }>): Promise<PurchaseOrder> {
  const order = await getOrderRow(db, orderId);
  const messages = changes.map((c) => `${CHANGE_LABELS[c.kind]}${c.item ? ` (${c.item})` : ''}: ${c.detail}`);
  const actor: Actor = { name: claimant.name, kind: 'bot' };
  if (order.status === 'claimed') {
    requireClaim(order, claimant);
    if (order.uncertainAt || !order.claimExpiresAt || order.claimExpiresAt<=new Date()) throw conflict('Reconcile the uncertain checkout first.');
    await addEvent(db, orderId, 'changed', actor, `Reported before placing: ${messages.join(' ')}`, { changes });
    return submitOrder(db, orderId, actor, messages.map((m) => `GrokBot: ${m}`));
  }
  if (['placed', 'shipped', 'partial', 'received'].includes(order.status)) {
    if (order.claimedBy !== claimant.key && claimant.key) { /* any purchasing bot may report a later vendor change */ }
    const mismatches: OrderMismatch[] = changes.map((c) => ({ kind: c.kind === 'backordered' ? 'backordered' : c.kind === 'call_for_price' ? 'call_for_price' : c.kind === 'substitution' ? 'substitution' : c.kind === 'price_change' ? 'price' : c.kind === 'quantity' ? 'quantity' : c.kind === 'ship_method' ? 'ship_method' : 'other', money: c.kind === 'price_change', message: `${CHANGE_LABELS[c.kind]}${c.item ? ` (${c.item})` : ''}: ${c.detail}` }));
    await addEvent(db, orderId, 'changed', actor, `Vendor change after placing: ${messages.join(' ')}`, { changes });
    const [row] = await db.update(purchaseOrders).set({ mismatches: [...order.mismatches, ...mismatches], mismatchStatus: 'open', updatedAt: new Date() }).where(eq(purchaseOrders.id, orderId)).returning();
    await flagMismatches(db, row!, mismatches);
    return row!;
  }
  throw conflict(`Claim the order first (it is "${STATUS_LABELS[order.status] ?? order.status}").`, 'not_claimed');
}

async function flagMismatches(db: Db, order: PurchaseOrder, mismatches: OrderMismatch[]) {
  await addEvent(db, order.id, 'mismatch', { name: 'Purchasing check', kind: 'system' }, `Differs from what was approved: ${mismatches.map((m) => m.kind).join(', ')}.`, { mismatches });
  await notify(db, {
    userIds: await purchasingRecipients(db), module: 'purchasing', kind: 'purchase_mismatch',
    title: `${orderTitle(order)} differs from what was approved`, body: mismatches.map((m) => m.message).join(' ').slice(0, 500), url: `/purchasing/orders/${order.id}`,
    dedupeKey: `purchasing:mismatch:${order.id}:${order.mismatches.length}`,
  });
}

export async function resolveMismatches(db: Db, orderId: string, actor: Actor, note: string | null): Promise<PurchaseOrder> {
  const result=await db.transaction(async tx=>{
    await lockOrder(tx,orderId);
    await requireOwnerActor(tx,actor);
    return resolveMismatchesLocked(tx,orderId,actor,note);
  });
  return result;
}

async function resolveMismatchesLocked(db: Db, orderId: string, actor: Actor, note: string | null): Promise<PurchaseOrder> {
  const order = await getOrderRow(db, orderId);
  if (order.mismatchStatus !== 'open') throw conflict('There are no open differences on this order.');
  const [row] = await db.update(purchaseOrders).set({ mismatchStatus: 'accepted', mismatchResolvedByName: actor.name, updatedAt: new Date() }).where(eq(purchaseOrders.id, orderId)).returning();
  await addEvent(db, orderId, 'mismatch_accepted', actor, `Differences accepted by ${actor.name}${note ? `: ${note}` : '.'}`, { actorId: actor.userId });
  return row!;
}

// ---------- People: receive, cancel, reopen ----------

export async function receiveOrder(db: Db, orderId: string, received: Array<{ lineId: string; quantity: number }>, actor: Actor): Promise<PurchaseOrder> {
  const result=await db.transaction(async tx=>{
    await lockOrder(tx,orderId);
    return receiveOrderLocked(tx,orderId,received,actor);
  });
  return result;
}

async function receiveOrderLocked(db: Db, orderId: string, received: Array<{ lineId: string; quantity: number }>, actor: Actor): Promise<PurchaseOrder> {
  const order = await getOrderRow(db, orderId);
  if (!['placed', 'shipped', 'partial'].includes(order.status)) throw conflict('Only placed orders can be received.', 'bad_status');
  const lines = await orderLines(db, orderId);
  if (new Set(received.map(r=>r.lineId)).size!==received.length) throw badRequest('Check each order line once.');
  const moved: Array<{ line: PurchaseOrderLine; qty: number }> = [];
  for (const r of received) {
    const line = lines.find((l) => l.id === r.lineId);
    if (!line) throw badRequest('That line is not on this order.');
    const max = line.placedQuantity ?? line.quantity;
    const qty = Math.max(0, Math.min(max, Math.floor(r.quantity)));
    if (qty === line.receivedQuantity) continue;
    await db.update(purchaseOrderLines).set({ receivedQuantity: qty }).where(eq(purchaseOrderLines.id, line.id));
    if (qty > line.receivedQuantity) moved.push({ line, qty: qty - line.receivedQuantity });
    line.receivedQuantity = qty;
  }
  const all = lines.every((l) => l.receivedQuantity >= (l.placedQuantity ?? l.quantity));
  const any = lines.some((l) => l.receivedQuantity > 0);
  const status = all ? 'received' : any ? 'partial' : order.status;
  const [row] = await db.update(purchaseOrders).set({ status, updatedAt: new Date() }).where(eq(purchaseOrders.id, orderId)).returning();
  await addEvent(db, orderId, 'received', actor, `${actor.name} checked in ${received.map((r) => `${r.quantity} × ${lines.find((l) => l.id === r.lineId)?.itemName}`).join(', ')}.`);
  // Arrived at NextFab, or at the client's site. Staging and installing stay with a person on the job.
  if (moved.length) await applyToProjectLines(db, row!, moved, order.shipToKind === 'site' ? 'Onsite' : 'Staples', actor, { onlyWhenComplete: true });
  await activateMaterials(db, lines.flatMap(l => l.projectItemId ? [l.projectItemId] : []));
  return row!;
}

export async function cancelOrder(db: Db, orderId: string, actor: Actor, note: string | null): Promise<PurchaseOrder> {
  const result=await db.transaction(async tx=>{
    await lockOrder(tx,orderId);
    return cancelOrderLocked(tx,orderId,actor,note);
  });
  return result;
}

async function cancelOrderLocked(db: Db, orderId: string, actor: Actor, note: string | null): Promise<PurchaseOrder> {
  const order = await getOrderRow(db, orderId);
  if (!['prepared', 'needs_approval', 'approved', 'failed', 'declined'].includes(order.status)) throw conflict('Placed orders cannot be cancelled here: start a return instead.', 'bad_status');
  const [row] = await db.update(purchaseOrders).set({ status: 'cancelled', decisionNote: note, claimedBy: null, claimExpiresAt: null, updatedAt: new Date() }).where(eq(purchaseOrders.id, orderId)).returning();
  await db.update(purchaseRequests).set({ status: 'open', orderId: null, updatedAt: new Date() }).where(and(eq(purchaseRequests.orderId, orderId), eq(purchaseRequests.status, 'on_order')));
  await addEvent(db, orderId, 'cancelled', actor, `Cancelled by ${actor.name}${note ? `: ${note}` : '.'} Its lines are back on the to-order list.`);
  return row!;
}

/** A failed order goes back through the rules (and to GrokBot if they pass). */
export async function retryOrder(db: Db, orderId: string, actor: Actor): Promise<PurchaseOrder> {
  const result=await db.transaction(async tx=>{
    await lockOrder(tx,orderId);
    return retryOrderLocked(tx,orderId,actor);
  });
  if (result.status==='approved') await emitOrderApproved(db,result);
  return result;
}

async function retryOrderLocked(db: Db, orderId: string, actor: Actor): Promise<PurchaseOrder> {
  const order = await getOrderRow(db, orderId);
  if (order.status !== 'failed') throw conflict('Only orders GrokBot could not place can be retried.', 'bad_status');
  await addEvent(db, orderId, 'retry', actor, `${actor.name} sent it back to the purchase rules.`);
  return submitOrder(db, orderId, actor, [],false);
}

/** Changes the ship-to of an order that is not placed yet; it goes through the rules again. */
export async function changeShipTo(db: Db, orderId: string, kind: 'primary' | 'site', actor: Actor): Promise<PurchaseOrder> {
  const result=await db.transaction(async tx=>{
    await lockOrder(tx,orderId);
    return changeShipToLocked(tx,orderId,kind,actor);
  });
  if (result.status==='approved') await emitOrderApproved(db,result);
  return result;
}

async function changeShipToLocked(db: Db, orderId: string, kind: 'primary' | 'site', actor: Actor): Promise<PurchaseOrder> {
  const order = await getOrderRow(db, orderId);
  if (!['prepared', 'needs_approval', 'approved'].includes(order.status)) throw conflict('The ship-to can only change before GrokBot claims the order.', 'bad_status');
  const rules = await getBusinessRules(db);
  const job = order.projectId ? await loadJob(db, order.projectId) : null;
  const shipTo = shipToFor(rules, kind, job ? { firstName: firstNameOf(job), address: job.siteAddress } : null);
  await db.update(purchaseOrders).set({ shipToKind: shipTo.kind, shipToLabel: shipTo.label, shipToAddress: shipTo.address, updatedAt: new Date() }).where(eq(purchaseOrders.id, orderId));
  await addEvent(db, orderId, 'ship_to', actor, `Ship-to changed to ${shipTo.label} by ${actor.name}.`);
  return order.status === 'prepared' ? getOrderRow(db, orderId)
    : submitOrder(db,orderId,actor,['The shipping destination changed.',...order.approvalReasons],false);
}

// ---------- Equipment lines ----------

/** Forward order of SOP statuses: purchasing only ever moves a line forward. */
const STATUS_RANK: Record<string, number> = { '': 0, '-': 0, 'not ordered': 0, ordered: 1, couriered: 2, 'in transit': 3, staples: 4, nextfab: 4, inventory: 4, locker: 5, van: 6, onsite: 7 };

/**
 * Moves the job's equipment lines forward (Ordered → Couriered → In Transit → NextFab/Onsite) and adds ordered
 * quantities, with an activity-log entry each. Never touches staged/installed fields (SPN-041), never moves a line
 * backwards, and leaves Client Supplied / Returned lines alone.
 */
export async function applyToProjectLines(db: Db, order: PurchaseOrder, list: Array<{ line: PurchaseOrderLine; qty: number }>, status: string, actor: Actor, opts: { addOrdered?: boolean; onlyWhenComplete?: boolean } = {}) {
  const who = actor.kind === 'bot' ? `Purchasing (${actor.name})` : `Purchasing (${actor.name})`;
  for (const { line, qty } of list) {
    if (!line.projectItemId) continue;
    const [item] = await db.select().from(projectItems).where(eq(projectItems.id, line.projectItemId));
    if (!item) continue;
    const changes: Record<string, unknown> = {};
    if (opts.addOrdered && qty > 0) {
      changes.qtyOrdered = Number(item.qtyOrdered ?? 0) + qty;
      changes.orderDate = todayLocal();
      if (!item.vendor) changes.vendor = order.vendor;
      if (!item.invoicePoNumber && order.vendorOrderNumber) changes.invoicePoNumber = order.vendorOrderNumber;
    }
    const current = norm(item.lastUpdatedStatus1);
    const ordered = Number((changes.qtyOrdered as number | undefined) ?? item.qtyOrdered ?? 0);
    const complete = !opts.onlyWhenComplete || line.receivedQuantity >= (line.placedQuantity ?? line.quantity);
    const frozen = isClientSupplied(current, item.whoSuppliesItem) || current === 'returned';
    if (!frozen && complete && (qty > 0 || ordered > 0) && (STATUS_RANK[current] ?? 0) < (STATUS_RANK[norm(status)] ?? 0)) {
      changes.lastUpdatedStatus1 = status;
      changes.status1UpdatedAt = new Date();
    }
    if (!Object.keys(changes).length) continue;
    await db.update(projectItems).set({ ...changes, updatedAt: new Date() }).where(eq(projectItems.id, item.id));
    for (const [field, value] of Object.entries(changes)) {
      if (field === 'status1UpdatedAt') continue;
      await db.insert(itemActivityLog).values({
        itemId: item.id, userId: actor.userId ?? null, userName: who, fieldName: field,
        oldValue: String((item as Record<string, unknown>)[field] ?? ''), newValue: String(value), changeType: 'update',
      });
    }
  }
}

// ---------- Reading ----------

export async function getOrderRow(db: Db, orderId: string): Promise<PurchaseOrder> {
  const [row] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, orderId));
  if (!row) throw notFound('That order does not exist.');
  return row;
}

export async function orderLines(db: Db, orderId: string): Promise<PurchaseOrderLine[]> {
  return db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.orderId, orderId)).orderBy(asc(purchaseOrderLines.sortOrder));
}

export async function orderEvents(db: Db, orderId: string) {
  return db.select().from(purchaseOrderEvents).where(eq(purchaseOrderEvents.orderId, orderId)).orderBy(desc(purchaseOrderEvents.createdAt));
}

/** Synchronous route guard. decidePurchaseApproval verifies the account ID under the order lock. */
export function assertApprover(p: Principal) {
  if (!p.isAdmin || p.via !== 'session') throw forbidden("Only the signed-in company owner can approve or decline orders.");
}

export { getBusinessRules };
export type { BusinessRules };
