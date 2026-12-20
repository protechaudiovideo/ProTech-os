import { proposalRelease } from '../projects/accepted-plan';
import { activateMaterials } from '../engineering/bench-sync';
// Prepared orders, approval and GrokBot's claim/report flow (plan 5.4 steps 3–5; D-37, D-39, D-41; PUR-030..PUR-062).
// The app builds one order per vendor per job batch, applies the approval rules, and then waits: GrokBot claims an
// approved order, places it on the vendor's site, and reports the order number, total, ship method, the cart it
// placed and proof. The app compares the report with what was approved and flags every difference for Ben.
// Status reaches the job's equipment lines (Ordered, Couriered, In Transit, NextFab, Onsite) but never Staged or
// Installed: those need a person (SPN-041).
import { and, asc, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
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
import { freeStock, isAllowance, pendingByLine, timingFor, UNPLACED_ORDER_STATUSES } from './shortage';

const UNPLACED: readonly string[] = UNPLACED_ORDER_STATUSES;
import { paymentNoteFor, poNameFor, shipToFor, vendorDef } from './vendors';

const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const dollars = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const STATUS_LABELS: Record<string, string> = {
  prepared: 'Prepared',
  needs_approval: "Needs Ben's approval",
  approved: 'Approved, ready for GrokBot',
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

export async function planOrders(db: Db, input: PrepareInput) {
  const ids = [...new Set(input.requestIds)];
  if (!ids.length) throw badRequest('Pick at least one item to order.');
  const reqs = await db.select().from(purchaseRequests).where(inArray(purchaseRequests.id, ids));
  if (reqs.length !== ids.length) throw notFound('Some of those requests no longer exist.');
  const notOpen = reqs.filter((r) => r.status !== 'open');
  if (notOpen.length) throw conflict(`${notOpen.map((r) => r.itemName).join(', ')} ${notOpen.length === 1 ? 'is' : 'are'} not open to order (already on an order, waiting for review, or cancelled).`, 'not_open');
  const noVendor = reqs.filter((r) => !r.vendor?.trim());
  if (noVendor.length) throw badRequest(`Pick a vendor for ${noVendor.map((r) => r.itemName).join(', ')}.`, 'no_vendor');

  const rules = await getBusinessRules(db);
  if (reqs.some(r => isAllowance(r.itemName, rules))) throw badRequest('The extra parts allowance cannot be ordered.');
  const groups = new Map<string, PurchaseRequest[]>();
  for (const r of reqs) {
    const key = `${r.projectId ?? ''}|${norm(r.vendor)}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  // Check every job first, so nothing is created when one is blocked.
  const jobs = new Map<string, JobContext>();
  for (const r of reqs) {
    if (!r.projectId || jobs.has(r.projectId)) continue;
    const job = await loadJob(db, r.projectId);
    if (!job) throw notFound('That job no longer exists.');
    if (!job.active || !job.accepted) throw conflict('Only active, accepted projects can be ordered.', 'job_blocked');
    jobs.set(r.projectId, job);
  }
  for (const [, list] of groups) {
    const job = list[0]!.projectId ? jobs.get(list[0]!.projectId)! : null;
    if (job && list.some((r) => r.source === 'shortage')) {
      const blocked = blockingGates(job);
      if (blocked.length) throw conflict(`${job.jobName} can't be ordered yet: ${blocked.join('; ')}.`, 'job_blocked');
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
  const { groups, jobs, rules } = await planOrders(db, input);
  const created: PurchaseOrder[] = [];
  for (const [, list] of groups) {
    const job = list[0]!.projectId ? jobs.get(list[0]!.projectId)! : null;
    const vendor = vendorDef(list[0]!.vendor)?.name ?? list[0]!.vendor!.trim();
    const timing = timingFor(job?.installDate ?? null, rules);
    const shipKind = input.shipTo ?? (timing.courier && job ? 'site' : 'primary');
    const shipTo = shipToFor(rules, shipKind, job ? { firstName: firstNameOf(job), address: job.siteAddress } : null);
    const total = list.every((r) => r.unitCostCents != null) ? list.reduce((t, r) => t + (r.unitCostCents ?? 0) * r.quantity, 0) : null;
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
      installDate: job?.installDate ?? null,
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
    created.push(await submitOrder(db, order!.id, actor));
  }
  return created;
}

// ---------- Approval ----------

export interface ApprovalResult { approved: boolean; reasons: string[]; notice: boolean }

/**
 * The approval rules (plan 5.4 step 4, D-41 buy-out rules): automatic when the job is accepted, the deposit
 * cleared, the list reconciled and inventory checked; necessary unquoted parts up to $100; named items under $500
 * with a notice to Ben; Mike (Project Manager) and Ben have no set limit for what they ask for themselves (D-41);
 * everything else waits for Ben. Substitutions, backorders and "Call for price" always wait for Ben.
 */
export async function evaluateApproval(db: Db, order: PurchaseOrder, lines: PurchaseOrderLine[], extraReasons: string[] = []): Promise<ApprovalResult> {
  const settings = await getPurchasingSettings(db);
  const reasons = [...extraReasons];
  let notice = false;
  const quoted = lines.filter((l) => l.quoted);
  if (quoted.length && order.projectId) {
    const job = await loadJob(db, order.projectId);
    if (!job) reasons.push('The job no longer exists.');
    else reasons.push(...blockingGates(job));
    // Inventory check, now: buy only what free stock and other open orders don't already cover.
    const stock = await freeStock(db, quoted.flatMap((l) => [l.itemName, l.partNumber ?? '']));
    const itemIds = quoted.map((l) => l.projectItemId).filter((x): x is string => !!x);
    const pending = await pendingByLine(db, itemIds);
    const rows = itemIds.length ? await db.select().from(projectItems).where(inArray(projectItems.id, itemIds)) : [];
    for (const l of quoted) {
      const item = rows.find((r) => r.id === l.projectItemId);
      if (!item) { reasons.push(`${l.itemName} is no longer on the job's equipment list.`); continue; }
      const free = Math.max(stock.get(norm(l.itemName)) ?? 0, stock.get(norm(l.partNumber)) ?? 0);
      const need = Math.max(0, Number(item.qtyRequired ?? 0) - Number(item.qtyOrdered ?? 0) - Number(item.qtyFromLocker ?? 0));
      const others = Math.max(0, (pending.get(item.id) ?? 0) - (UNPLACED.includes(order.status) ? l.quantity : 0));
      const allowed = Math.max(0, need - others - free);
      if (l.quantity > allowed) {
        reasons.push(free > 0 && l.quantity <= need - others
          ? `${l.itemName}: ${free} free in stock now. Order at most ${allowed}, and pull the rest from inventory.`
          : `${l.itemName}: ${l.quantity} on this order but the job needs ${Math.max(0, need - others)} more.`);
      }
    }
  }
  const unquoted = lines.filter((l) => !l.quoted);
  if (unquoted.length) {
    const reqIds = unquoted.map((l) => l.requestId).filter((x): x is string => !!x);
    const reqs = reqIds.length ? await db.select().from(purchaseRequests).where(inArray(purchaseRequests.id, reqIds)) : [];
    const roleOf = (l: PurchaseOrderLine) => reqs.find((r) => r.id === l.requestId)?.requestedByRole ?? 'other';
    // Ben's own and Mike's own requests have no set limit (D-41).
    const others = unquoted.filter((l) => !['admin', 'project_manager'].includes(roleOf(l)));
    if (others.length) {
      const unknown = others.filter((l) => l.unitCostCents == null);
      const total = others.reduce((t, l) => t + (l.unitCostCents ?? 0) * l.quantity, 0);
      const orderTotal = order.approvedTotalCents ?? total;
      if (unknown.length) reasons.push(`Price not known for ${unknown.map((l) => l.itemName).join(', ')} (not in the accepted scope).`);
      else if (total <= settings.unquotedAutoLimitCents) { /* necessary unquoted parts: approved */ }
      else if (others.every((l) => !!l.partNumber?.trim()) && orderTotal < settings.namedItemNoticeLimitCents) notice = true;
      else reasons.push(`Items not in the accepted scope come to ${dollars(total)} (over ${dollars(settings.unquotedAutoLimitCents)}).`);
    }
  }
  return { approved: reasons.length === 0, reasons: [...new Set(reasons)], notice };
}

/**
 * Asks Ben to approve an order. The approvals inbox (plan 5.2, built separately) will wire into this one function:
 * today it marks the order "Needs Ben's approval", records it, and notifies admins in ProTech OS (once per order).
 * Ben answers on the Purchasing screens (decidePurchaseApproval). Never sends anything outside the app.
 */
export async function requestPurchaseApproval(db: Db, order: PurchaseOrder): Promise<{ status: 'pending'; notified: number }> {
  if (order.status !== 'needs_approval') {
    await db.update(purchaseOrders).set({ status: 'needs_approval', updatedAt: new Date() }).where(eq(purchaseOrders.id, order.id));
  }
  const admins = await purchasingRecipients(db);
  const reasons = order.approvalReasons.length ? order.approvalReasons.join(' ') : 'It needs your yes.';
  const notified = await notify(db, {
    userIds: admins, module: 'purchasing', kind: 'purchase_approval',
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
export async function submitOrder(db: Db, orderId: string, actor: Actor, extraReasons: string[] = []): Promise<PurchaseOrder> {
  const order = await getOrderRow(db, orderId);
  if (!['prepared', 'needs_approval', 'claimed', 'failed'].includes(order.status)) throw conflict('This order is past approval.', 'bad_status');
  const lines = await orderLines(db, orderId);
  if (!lines.length) throw badRequest('The order has no lines.');
  const result = await evaluateApproval(db, order, lines, extraReasons);
  const now = new Date();
  const clearClaim = { claimedBy: null, claimedByName: null, claimedAt: null, claimExpiresAt: null };
  if (result.approved) {
    const [row] = await db.update(purchaseOrders).set({
      status: 'approved', approvalReasons: [], approvalNotice: result.notice, approvedAt: now, approvedByName: 'Automatic (purchase rules)', approvedAuto: true, updatedAt: now, ...clearClaim,
    }).where(eq(purchaseOrders.id, orderId)).returning();
    await addEvent(db, orderId, 'approved', { name: 'Purchase rules', kind: 'system' }, result.notice ? 'Approved by the purchase rules (named items under the notice limit; Ben was told).' : 'Approved by the purchase rules: every gate passed.');
    if (result.notice) {
      await notify(db, { userIds: await purchasingRecipients(db), module: 'purchasing', kind: 'purchase_notice', title: `FYI: ${orderTitle(row!)} was approved`, body: 'Named items under the notice limit.', url: `/purchasing/orders/${orderId}`, dedupeKey: `purchasing:notice:${orderId}` });
    }
    await emitOrderApproved(db, row!);
    return row!;
  }
  const [row] = await db.update(purchaseOrders).set({ status: 'needs_approval', approvalReasons: result.reasons, approvalNotice: false, approvedAt: null, approvedByName: null, approvedAuto: false, updatedAt: now, ...clearClaim })
    .where(eq(purchaseOrders.id, orderId)).returning();
  await addEvent(db, orderId, 'approval_requested', actor, `Needs Ben's approval: ${result.reasons.join(' ')}`);
  await requestPurchaseApproval(db, row!);
  return row!;
}

/** Ben's answer (Purchasing screens today; the approvals inbox later). Only a person who is an admin. */
export async function decidePurchaseApproval(db: Db, orderId: string, decision: 'approve' | 'decline', actor: Actor, note?: string | null): Promise<PurchaseOrder> {
  const order = await getOrderRow(db, orderId);
  if (order.status !== 'needs_approval') throw conflict('This order is not waiting for approval.', 'bad_status');
  const now = new Date();
  const [row] = await db.update(purchaseOrders).set(decision === 'approve'
    ? { status: 'approved', approvedAt: now, approvedByName: actor.name, approvedAuto: false, decisionNote: note ?? null, updatedAt: now }
    : { status: 'declined', declinedAt: now, declinedByName: actor.name, decisionNote: note ?? null, updatedAt: now })
    .where(and(eq(purchaseOrders.id, orderId), eq(purchaseOrders.status, 'needs_approval'))).returning();
  if (!row) throw conflict('Someone else answered first.', 'bad_status');
  await addEvent(db, orderId, decision === 'approve' ? 'approved' : 'declined', actor, `${decision === 'approve' ? 'Approved' : 'Declined'} by ${actor.name}${note ? `: ${note}` : '.'}`);
  if (decision === 'decline') {
    // The lines go back on the to-order list.
    await db.update(purchaseRequests).set({ status: 'open', orderId: null, updatedAt: now }).where(eq(purchaseRequests.orderId, orderId));
  } else {
    await emitOrderApproved(db, row);
  }
  return row;
}

// ---------- GrokBot: claim and report ----------

export interface Claimant { key: string; name: string }

export function claimantOf(p: Principal): Claimant {
  return { key: p.tokenId ? `token:${p.tokenId}` : `user:${p.userId}`, name: p.tokenName ?? p.name };
}

// Check again at claim time in the same UPDATE. A reversed deposit must
// block an already approved quoted order. Separate manual purchases keep their
// existing approval policy. Never block reporting a purchase already made.
const depositAllowsClaim = () => sql`(
  not exists(select 1 from purchasing.order_lines ol where ol.order_id = ${purchaseOrders.id} and ol.quoted)
  or coalesce(
    ${proposalRelease(sql`${purchaseOrders.projectId}`)} = 'released',
    not exists(select 1 from proposals.job_handoffs h where h.materials_project_id = ${purchaseOrders.projectId})
  )
)`;

/** Orders GrokBot may place now: approved, or claimed with the claim run out, or claimed by this caller. */
export async function readyOrders(db: Db, claimant: Claimant): Promise<PurchaseOrder[]> {
  const now = new Date();
  return db.select().from(purchaseOrders).where(and(depositAllowsClaim(), or(
    eq(purchaseOrders.status, 'approved'),
    and(eq(purchaseOrders.status, 'claimed'), or(lt(purchaseOrders.claimExpiresAt, now), eq(purchaseOrders.claimedBy, claimant.key))),
  ))).orderBy(asc(purchaseOrders.orderBy), asc(purchaseOrders.createdAt)).limit(50);
}

/** Locks an approved order for one bot, so two bots never place it twice. */
export async function claimOrder(db: Db, orderId: string, claimant: Claimant): Promise<PurchaseOrder> {
  const settings = await getPurchasingSettings(db);
  const now = new Date();
  const [row] = await db.update(purchaseOrders).set({
    status: 'claimed', claimedBy: claimant.key, claimedByName: claimant.name, claimedAt: now, claimExpiresAt: new Date(now.getTime() + settings.claimMinutes * 60_000), updatedAt: now,
  }).where(and(eq(purchaseOrders.id, orderId), depositAllowsClaim(), or(
    eq(purchaseOrders.status, 'approved'),
    and(eq(purchaseOrders.status, 'claimed'), or(lt(purchaseOrders.claimExpiresAt, now), eq(purchaseOrders.claimedBy, claimant.key))),
  ))).returning();
  if (!row) {
    const order = await getOrderRow(db, orderId);
    if (order.status === 'approved') throw conflict('The project deposit must clear before claiming quoted equipment.', 'job_blocked');
    if (order.status === 'claimed') throw conflict(`Already claimed by ${order.claimedByName ?? 'another bot'} until ${order.claimExpiresAt?.toISOString()}.`, 'already_claimed');
    throw conflict(`This order can't be claimed: it is "${STATUS_LABELS[order.status] ?? order.status}". Only approved orders can be placed.`, 'not_approved');
  }
  await addEvent(db, orderId, 'claimed', { name: claimant.name, kind: 'bot' }, `Claimed by ${claimant.name} for ${settings.claimMinutes} minutes.`);
  return row;
}

function requireClaim(order: PurchaseOrder, claimant: Claimant) {
  if (order.status !== 'claimed' || order.claimedBy !== claimant.key) {
    throw conflict(order.status === 'claimed' ? 'Another bot holds this order.' : `Claim the order first (it is "${STATUS_LABELS[order.status] ?? order.status}").`, 'not_claimed');
  }
}

export interface ReportedLine { partNumber?: string | null; name: string; quantity: number; unitPriceCents?: number | null; substituteFor?: string | null }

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

/** Compares GrokBot's report with the approved order (PUR-052). Money differences carry money: true. */
export function compareReport(order: Pick<PurchaseOrder, 'courier' | 'approvedTotalCents'>, lines: Array<Pick<PurchaseOrderLine, 'id' | 'itemName' | 'partNumber' | 'quantity' | 'unitCostCents'>>, report: Pick<PlacedReport, 'lines' | 'shipMethod' | 'totalCents'>, tolerancePercent: number):
  { mismatches: OrderMismatch[]; placed: Map<string, { quantity: number; unitPriceCents: number | null }> } {
  const mismatches: OrderMismatch[] = [];
  const placed = new Map<string, { quantity: number; unitPriceCents: number | null }>();
  const remaining = [...lines];
  const key = (s: unknown) => norm(s).replace(/[^a-z0-9]/g, '');
  for (const r of report.lines) {
    if (r.substituteFor) {
      mismatches.push({ kind: 'substitution', message: `Substitution: ${r.name} instead of ${r.substituteFor}. Substitutions need Ben.` });
    }
    const target = r.substituteFor ?? r.partNumber ?? r.name;
    const idx = remaining.findIndex((l) => (r.partNumber && l.partNumber && key(l.partNumber) === key(r.partNumber)) || (r.substituteFor && (key(l.partNumber) === key(r.substituteFor) || key(l.itemName) === key(r.substituteFor)))
      || key(l.itemName) === key(r.name) || (key(target).length >= 4 && (key(l.itemName).includes(key(target)) || key(target).includes(key(l.itemName)))));
    if (idx < 0) {
      mismatches.push({ kind: 'extra_line', message: `Extra line not on the approved order: ${r.quantity} × ${r.name}${r.partNumber ? ` (${r.partNumber})` : ''}.` });
      continue;
    }
    const line = remaining.splice(idx, 1)[0]!;
    placed.set(line.id, { quantity: r.quantity, unitPriceCents: r.unitPriceCents ?? null });
    if (r.quantity !== line.quantity) mismatches.push({ kind: 'quantity', message: `${line.itemName}: ${r.quantity} placed, ${line.quantity} approved.` });
    if (r.unitPriceCents != null && line.unitCostCents != null && r.unitPriceCents > line.unitCostCents * (1 + tolerancePercent / 100)) {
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
  return { mismatches, placed };
}

export async function reportPlaced(db: Db, orderId: string, claimant: Claimant, report: PlacedReport): Promise<{ order: PurchaseOrder; mismatches: OrderMismatch[] }> {
  const order = await getOrderRow(db, orderId);
  requireClaim(order, claimant);
  if (!report.confirmationText?.trim() && !report.confirmationUrl?.trim() && !report.confirmationFileId) {
    throw badRequest('Proof is required: the vendor confirmation text, its link, or an attachment.', 'proof_required');
  }
  const settings = await getPurchasingSettings(db);
  const lines = await orderLines(db, orderId);
  const { mismatches, placed } = compareReport(order, lines, report, settings.totalTolerancePercent);
  const now = new Date();
  const actor: Actor = { name: claimant.name, kind: 'bot' };
  const [row] = await db.update(purchaseOrders).set({
    status: 'placed', vendorOrderNumber: report.vendorOrderNumber.trim(), placedTotalCents: report.totalCents, shipMethod: report.shipMethod,
    confirmationText: report.confirmationText?.slice(0, 20_000) ?? null, confirmationUrl: report.confirmationUrl ?? null, confirmationFileId: report.confirmationFileId ?? null,
    placedAt: now, placedByName: claimant.name, claimExpiresAt: null,
    mismatches: [...order.mismatches, ...mismatches], mismatchStatus: mismatches.length || order.mismatchStatus === 'open' ? 'open' : 'none', updatedAt: now,
  }).where(eq(purchaseOrders.id, orderId)).returning();
  for (const l of lines) {
    const p = placed.get(l.id);
    await db.update(purchaseOrderLines).set({ placedQuantity: p?.quantity ?? 0, placedUnitCostCents: p?.unitPriceCents ?? null }).where(eq(purchaseOrderLines.id, l.id));
  }
  await addEvent(db, orderId, 'placed', actor, `Placed by ${claimant.name}: vendor order ${report.vendorOrderNumber}, ship method ${report.shipMethod}.`, {
    totalCents: report.totalCents, lines: report.lines, confirmationUrl: report.confirmationUrl ?? null, hasText: !!report.confirmationText, fileId: report.confirmationFileId ?? null,
  });
  // The job's equipment lines: ordered quantity and status (never Staged or Installed).
  await applyToProjectLines(db, row!, lines.map((l) => ({ line: l, qty: placed.get(l.id)?.quantity ?? 0 })), order.courier ? 'Couriered' : 'Ordered', actor, { addOrdered: true });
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

export async function reportFailed(db: Db, orderId: string, claimant: Claimant, reason: string): Promise<PurchaseOrder> {
  const order = await getOrderRow(db, orderId);
  requireClaim(order, claimant);
  const now = new Date();
  const [row] = await db.update(purchaseOrders).set({ status: 'failed', failureReason: reason, claimExpiresAt: null, updatedAt: now }).where(eq(purchaseOrders.id, orderId)).returning();
  await addEvent(db, orderId, 'failed', { name: claimant.name, kind: 'bot' }, `Could not place it: ${reason}`);
  await notify(db, {
    userIds: await purchasingRecipients(db, { editors: true }), module: 'purchasing', kind: 'purchase_failed',
    title: `GrokBot could not place ${orderTitle(row!)}`, body: reason, url: `/purchasing/orders/${orderId}`, dedupeKey: `purchasing:failed:${orderId}:${now.getTime()}`,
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
  const order = await getOrderRow(db, orderId);
  const messages = changes.map((c) => `${CHANGE_LABELS[c.kind]}${c.item ? ` (${c.item})` : ''}: ${c.detail}`);
  const actor: Actor = { name: claimant.name, kind: 'bot' };
  if (order.status === 'claimed') {
    requireClaim(order, claimant);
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
  const order = await getOrderRow(db, orderId);
  if (order.mismatchStatus !== 'open') throw conflict('There are no open differences on this order.');
  const [row] = await db.update(purchaseOrders).set({ mismatchStatus: 'accepted', mismatchResolvedByName: actor.name, updatedAt: new Date() }).where(eq(purchaseOrders.id, orderId)).returning();
  await addEvent(db, orderId, 'mismatch_accepted', actor, `Differences accepted by ${actor.name}${note ? `: ${note}` : '.'}`);
  return row!;
}

// ---------- People: receive, cancel, reopen ----------

export async function receiveOrder(db: Db, orderId: string, received: Array<{ lineId: string; quantity: number }>, actor: Actor): Promise<PurchaseOrder> {
  const order = await getOrderRow(db, orderId);
  if (!['placed', 'shipped', 'partial'].includes(order.status)) throw conflict('Only placed orders can be received.', 'bad_status');
  const lines = await orderLines(db, orderId);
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
  const order = await getOrderRow(db, orderId);
  if (!['prepared', 'needs_approval', 'approved', 'failed', 'declined'].includes(order.status)) throw conflict('Placed orders cannot be cancelled here: start a return instead.', 'bad_status');
  const [row] = await db.update(purchaseOrders).set({ status: 'cancelled', decisionNote: note, claimedBy: null, claimExpiresAt: null, updatedAt: new Date() }).where(eq(purchaseOrders.id, orderId)).returning();
  await db.update(purchaseRequests).set({ status: 'open', orderId: null, updatedAt: new Date() }).where(and(eq(purchaseRequests.orderId, orderId), eq(purchaseRequests.status, 'on_order')));
  await addEvent(db, orderId, 'cancelled', actor, `Cancelled by ${actor.name}${note ? `: ${note}` : '.'} Its lines are back on the to-order list.`);
  return row!;
}

/** A failed order goes back through the rules (and to GrokBot if they pass). */
export async function retryOrder(db: Db, orderId: string, actor: Actor): Promise<PurchaseOrder> {
  const order = await getOrderRow(db, orderId);
  if (order.status !== 'failed') throw conflict('Only orders GrokBot could not place can be retried.', 'bad_status');
  await addEvent(db, orderId, 'retry', actor, `${actor.name} sent it back to the purchase rules.`);
  return submitOrder(db, orderId, actor);
}

/** Changes the ship-to of an order that is not placed yet; it goes through the rules again. */
export async function changeShipTo(db: Db, orderId: string, kind: 'primary' | 'site', actor: Actor): Promise<PurchaseOrder> {
  const order = await getOrderRow(db, orderId);
  if (!['prepared', 'needs_approval', 'approved'].includes(order.status)) throw conflict('The ship-to can only change before GrokBot claims the order.', 'bad_status');
  const rules = await getBusinessRules(db);
  const job = order.projectId ? await loadJob(db, order.projectId) : null;
  const shipTo = shipToFor(rules, kind, job ? { firstName: firstNameOf(job), address: job.siteAddress } : null);
  await db.update(purchaseOrders).set({ shipToKind: shipTo.kind, shipToLabel: shipTo.label, shipToAddress: shipTo.address, updatedAt: new Date() }).where(eq(purchaseOrders.id, orderId));
  await addEvent(db, orderId, 'ship_to', actor, `Ship-to changed to ${shipTo.label} by ${actor.name}.`);
  return order.status === 'approved' ? submitOrder(db, orderId, actor) : getOrderRow(db, orderId);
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
    const frozen = current === 'client supplied' || current === 'returned';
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

/** Admins only may answer approvals; bots never. */
export function assertApprover(p: Principal) {
  if (!p.isAdmin || p.via !== 'session') throw forbidden("Only Ben (an admin) can approve or decline orders.");
}

export { getBusinessRules };
export type { BusinessRules };
