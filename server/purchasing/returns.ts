import { withItemQuantity } from '@shared/protrack-titles';
// Request a return (Ben, Dec 13; docs/features/purchasing.md PUR-130..PUR-147): "type in the name of an item we
// ordered and request a return. That gets sent to GrokBot and then GrokBot comes back after a few minutes with a
// return label for you to be able to print."
//
// ProTech OS asks; Remy (GrokBot's "Orders & Returns" bot) does the vendor-site work and reports back through the MCP
// tools in tools.ts (returns_ready, return_claim, return_report_label, return_report_failed, return_report_update).
// ProTech OS never logs into a vendor site. The label is stored privately (core.files, Purchasing permission).
//
//   searchOrdered       what we ordered, by item name: purchasing order lines, Projects equipment lines with a PO /
//                       invoice number, ProTrack packages; newest first, no prices
//   requestReturn       creates the return (status requested), with a duplicate guard per order line / job line /
//                       package, and tells the listeners (the GrokBot push in server/automations/grokbot-returns.ts)
//   claim / label / failed / update   the bot's side, with an atomic claim like purchasing orders
//   markShipped         a person drops it off: tracking becomes a ProTrack *return* package (outside receiving)
//   checkWaitingReturns Ben hears once when a requested return has no label after the setting (30 minutes)
import { and, desc, eq, ilike, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import {
  automationFirings, files, purchaseOrderLines, purchaseOrders, purchaseReturns, OPEN_RETURN_STATUSES,
  type PurchaseReturn, type ReturnReasonKind, type ReturnSource, type ShipToAddress,
} from '@shared/schema';
import { items as projectItems, projects as projectLists } from '@shared/schema/projects';
import { packages, type Carrier, type Package } from '@shared/schema/protrack';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { sha256 } from '../lib/crypto';
import { notify } from '../platform/notifications';
import { saveFile } from '../platform/files';
import { getBusinessRules } from '../rules/store';
import { onReturnPackageDelivered } from '../protrack/storage';
import { getPurchasingSettings } from './context';
import { addEvent, purchasingRecipients, type Actor, type Claimant } from './orders';
import { detectCarrier, normalizeTracking, protrackOwnerFor } from './tracking';

export const RETURN_STATUS_LABELS: Record<string, string> = {
  requested: 'Sent to GrokBot, waiting for the label',
  open: 'To do',
  label_ready: 'Label ready',
  sent: 'Sent back',
  refund_pending: 'Waiting for refund',
  refunded: 'Refunded',
  closed: 'Closed',
  failed: 'GrokBot could not get a label',
};
export const REASON_LABELS: Record<ReturnReasonKind, string> = {
  wrong_item: 'Wrong item', damaged: 'Damaged', not_needed: 'Not needed', defective: 'Defective', other: 'Other',
};
export const METHOD_LABELS: Record<string, string> = {
  remy_decides: 'Remy decides', ship_back: 'Ship back', drop_off: 'Drop off', vendor_pickup: 'Vendor pickup', rma_replacement: 'RMA replacement', keep: 'Keep it (decided)',
};

export const RETURN_PUSH_RULE = 'return_requested_grokbot' as const;
export const returnPushKey = (r: Pick<PurchaseReturn, 'id' | 'requestedAt'>) => `return:${r.id}:${r.requestedAt ? r.requestedAt.getTime() : 0}`;

// ---------- Listeners (the GrokBot push) ----------
type RequestedListener = (db: Db, ret: PurchaseReturn) => Promise<void> | void;
const requestedListeners = new Set<RequestedListener>();
export function onReturnRequested(fn: RequestedListener): () => void {
  requestedListeners.add(fn);
  return () => requestedListeners.delete(fn);
}
async function emitRequested(db: Db, ret: PurchaseReturn) {
  for (const fn of requestedListeners) {
    try {
      await fn(db, ret);
    } catch (err) {
      console.error('[purchasing] onReturnRequested listener failed', err instanceof Error ? err.message : err);
    }
  }
}

// ---------- Search what we ordered ----------

export interface OrderedHit {
  /** order_line | project_item | package */
  kind: Exclude<ReturnSource, 'free'>;
  id: string;
  itemName: string;
  partNumber: string | null;
  vendor: string | null;
  /** The vendor's order number, else the PO / invoice number. */
  orderNumber: string | null;
  orderId: string | null;
  orderLabel: string | null;
  orderDate: string | null;
  jobName: string | null;
  poName: string | null;
  quantity: number;
  /** An open return already covers it (the duplicate guard). */
  openReturnId: string | null;
}

const ymd = (d: Date | string | null | undefined) => (d ? (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10)) : null);
const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;

/** What we ordered whose name (or part number) matches, newest first. No prices. */
export async function searchOrdered(db: Db, rawQuery: string, limit = 25): Promise<OrderedHit[]> {
  const q = rawQuery.trim();
  if (q.length < 2) return [];
  const pat = like(q);
  const hits: Array<OrderedHit & { at: number }> = [];

  // 1. Purchasing order lines on orders GrokBot placed (or later).
  const lines = await db.select({ line: purchaseOrderLines, order: purchaseOrders }).from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.orderId))
    .where(and(
      inArray(purchaseOrders.status, ['placed', 'shipped', 'partial', 'received']),
      or(ilike(purchaseOrderLines.itemName, pat), ilike(purchaseOrderLines.partNumber, pat), ilike(purchaseOrderLines.brand, pat)),
    ))
    .orderBy(desc(purchaseOrders.placedAt)).limit(limit);
  const coveredItems = new Set<string>();
  for (const { line, order } of lines) {
    if (line.projectItemId) coveredItems.add(line.projectItemId);
    const at = order.placedAt ?? order.createdAt;
    hits.push({
      kind: 'order_line', id: line.id, itemName: line.itemName, partNumber: line.partNumber, vendor: order.vendor,
      orderNumber: order.vendorOrderNumber, orderId: order.id, orderLabel: `Order ${order.number}`, orderDate: ymd(at),
      jobName: order.customerName ?? order.jobName, poName: order.poName, quantity: line.placedQuantity ?? line.quantity, openReturnId: null, at: at.getTime(),
    });
  }

  // 2. Projects equipment lines that carry a PO / invoice number (ordered outside Purchasing, e.g. before it existed).
  const items = await db.select({ item: projectItems, list: projectLists }).from(projectItems)
    .innerJoin(projectLists, eq(projectLists.id, projectItems.projectId))
    .where(and(
      sql`coalesce(${projectItems.invoicePoNumber}, '') <> ''`,
      or(ilike(projectItems.itemName, pat), ilike(projectItems.modelPartSku, pat), ilike(projectItems.brand, pat)),
    ))
    .orderBy(sql`${projectItems.orderDate} desc nulls last`, desc(projectItems.createdAt)).limit(limit);
  for (const { item, list } of items) {
    if (coveredItems.has(item.id)) continue; // already listed through its purchasing order
    const at = item.orderDate ? new Date(`${item.orderDate}T12:00:00Z`) : item.createdAt ?? new Date(0);
    hits.push({
      kind: 'project_item', id: item.id, itemName: item.itemName ?? 'Item', partNumber: item.modelPartSku, vendor: item.vendor,
      orderNumber: item.invoicePoNumber, orderId: null, orderLabel: null, orderDate: item.orderDate ?? ymd(item.createdAt),
      jobName: list.clientName ?? list.name, poName: null, quantity: Math.max(1, item.qtyOrdered ?? item.qtyRequired ?? 1), openReturnId: null, at: at.getTime(),
    });
  }

  // 3. ProTrack packages (deliveries, not returns) named after the item.
  const pkgs = await db.select().from(packages)
    .where(and(eq(packages.isReturn, false), or(ilike(packages.name, pat), ilike(packages.description, pat))))
    .orderBy(desc(packages.createdAt)).limit(limit);
  for (const p of pkgs) {
    hits.push({
      kind: 'package', id: p.id, itemName: p.name || p.description || 'Package', partNumber: null, vendor: null,
      orderNumber: p.poNumber, orderId: null, orderLabel: `${p.carrier.toUpperCase()} ${p.trackingNumber}`, orderDate: ymd(p.createdAt),
      jobName: null, poName: p.poNumber, quantity: 1, openReturnId: null, at: (p.createdAt ?? new Date(0)).getTime(),
    });
  }

  hits.sort((a, b) => b.at - a.at);
  const top = hits.slice(0, limit);
  // The duplicate guard, shown before anyone presses the button.
  const open = top.length ? await db.select({ id: purchaseReturns.id, orderLineId: purchaseReturns.orderLineId, projectItemId: purchaseReturns.projectItemId, packageId: purchaseReturns.packageId, source: purchaseReturns.source })
    .from(purchaseReturns).where(and(inArray(purchaseReturns.status, [...OPEN_RETURN_STATUSES]), or(
      inArray(purchaseReturns.orderLineId, top.filter((h) => h.kind === 'order_line').map((h) => h.id).concat(['00000000-0000-0000-0000-000000000000'])),
      inArray(purchaseReturns.projectItemId, top.filter((h) => h.kind === 'project_item').map((h) => h.id).concat([''])),
      and(eq(purchaseReturns.source, 'package'), inArray(purchaseReturns.packageId, top.filter((h) => h.kind === 'package').map((h) => h.id).concat(['']))),
    ))) : [];
  return top.map(({ at: _at, ...h }) => ({
    ...h,
    openReturnId: open.find((r) => (h.kind === 'order_line' && r.orderLineId === h.id) || (h.kind === 'project_item' && r.projectItemId === h.id) || (h.kind === 'package' && r.source === 'package' && r.packageId === h.id))?.id ?? null,
  }));
}

// ---------- Request ----------

export interface RequestInput {
  source: ReturnSource;
  /** The order line, job line or package id (not for free text). */
  sourceId?: string | null;
  itemName?: string | null;
  vendor?: string | null;
  orderNumber?: string | null;
  quantity: number;
  reasonKind: ReturnReasonKind;
  reasonNote?: string | null;
  preferredMethod: string;
  notes?: string | null;
  photoFileIds?: string[];
}

export async function requestReturn(db: Db, input: RequestInput, p: Principal): Promise<PurchaseReturn> {
  const now = new Date();
  const base = {
    source: input.source, quantity: input.quantity, reasonKind: input.reasonKind,
    reason: [REASON_LABELS[input.reasonKind], input.reasonNote?.trim()].filter(Boolean).join(': '),
    preferredMethod: input.preferredMethod,
    method: input.preferredMethod !== 'remy_decides' ? input.preferredMethod : 'ship_back',
    notes: input.notes?.trim() || null, photoFileIds: input.photoFileIds ?? [],
    status: 'requested' as const, requestedAt: now, requestedById: p.userId, createdByName: p.name,
  };
  let values: typeof purchaseReturns.$inferInsert;
  let orderForEvent: string | null = null;
  if (input.source === 'order_line') {
    const [hit] = await db.select({ line: purchaseOrderLines, order: purchaseOrders }).from(purchaseOrderLines)
      .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.orderId)).where(eq(purchaseOrderLines.id, String(input.sourceId ?? '')));
    if (!hit) throw notFound('That order line does not exist.');
    const { line, order } = hit;
    const max = line.placedQuantity ?? line.quantity;
    if (input.quantity > Math.max(1, max)) throw badRequest(`Only ${max} were ordered on that line.`, 'too_many');
    orderForEvent = order.id;
    values = {
      ...base, orderId: order.id, orderLineId: line.id, projectItemId: line.projectItemId, projectId: order.projectId, jobName: order.customerName ?? order.jobName,
      itemName: line.itemName, vendor: order.vendor, orderNumber: order.vendorOrderNumber, orderDate: ymd(order.placedAt ?? order.createdAt), poName: order.poName,
    };
  } else if (input.source === 'project_item') {
    const [hit] = await db.select({ item: projectItems, list: projectLists }).from(projectItems)
      .innerJoin(projectLists, eq(projectLists.id, projectItems.projectId)).where(eq(projectItems.id, String(input.sourceId ?? '')));
    if (!hit) throw notFound('That job line does not exist.');
    values = {
      ...base, projectItemId: hit.item.id, projectId: hit.list.id, jobName: hit.list.clientName ?? hit.list.name,
      itemName: hit.item.itemName ?? 'Item', vendor: input.vendor?.trim() || hit.item.vendor, orderNumber: hit.item.invoicePoNumber, orderDate: hit.item.orderDate ?? null,
      poName: hit.list.clientName ?? null,
    };
  } else if (input.source === 'package') {
    const [pkg] = await db.select().from(packages).where(eq(packages.id, String(input.sourceId ?? '')));
    if (!pkg) throw notFound('That package does not exist.');
    values = {
      ...base, itemName: pkg.name || pkg.description || 'Package', vendor: input.vendor?.trim() || null, orderNumber: input.orderNumber?.trim() || pkg.poNumber,
      orderDate: ymd(pkg.createdAt), poName: pkg.poNumber, packageId: pkg.id,
    };
  } else {
    const itemName = input.itemName?.trim();
    if (!itemName) throw badRequest('Type the item.');
    if (!input.vendor?.trim()) throw badRequest('Say which vendor it came from.', 'vendor_required');
    values = { ...base, itemName, vendor: input.vendor.trim(), orderNumber: input.orderNumber?.trim() || null };
  }

  // The duplicate guard: one open return per order line, job line or package.
  const dup = await db.select({ id: purchaseReturns.id }).from(purchaseReturns).where(and(inArray(purchaseReturns.status, [...OPEN_RETURN_STATUSES]),
    input.source === 'order_line' ? eq(purchaseReturns.orderLineId, values.orderLineId!)
      : input.source === 'project_item' ? eq(purchaseReturns.projectItemId, values.projectItemId!)
        : input.source === 'package' ? and(eq(purchaseReturns.source, 'package'), eq(purchaseReturns.packageId, values.packageId!))
          : sql`false`)).limit(1);
  if (dup[0]) throw conflict('A return for this is already open.', 'duplicate_return');
  if (values.photoFileIds?.length) {
    const ok = await db.select({ id: files.id }).from(files).where(and(inArray(files.id, values.photoFileIds), eq(files.module, 'purchasing')));
    if (ok.length !== values.photoFileIds.length) throw badRequest('A photo was not found.');
  }
  let row: PurchaseReturn | undefined;
  try {
    [row] = await db.transaction(async tx => {
      if (values.orderLineId) {
        // Serialize with the native draft path, which must never enter the bot queue.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${values.orderLineId}, 73))`);
        const native = await tx.execute(sql`select id from purchasing.native_returns
          where order_line_id=${values.orderLineId} and status not in ('closed','cancelled') limit 1`);
        if (native.rows.length) throw conflict('A native return is already open for this item.', 'duplicate_return');
      }
      return tx.insert(purchaseReturns).values(values).returning();
    });
  } catch (err) {
    if (/purchase_returns_line_open_unique/.test(String((err as { cause?: { message?: string } })?.cause?.message ?? (err as Error)?.message))) {
      throw conflict('A return for this is already open.', 'duplicate_return');
    }
    throw err;
  }
  if (orderForEvent) await addEvent(db, orderForEvent, 'return', { name: p.name, kind: 'person', userId: p.userId }, `Return requested for ${row!.quantity} × ${row!.itemName} (${REASON_LABELS[input.reasonKind].toLowerCase()}); GrokBot gets the label.`);
  await emitRequested(db, row!);
  return row!;
}

/** "Send to GrokBot again" after a failure (a new request: a new push). */
export async function resendReturn(db: Db, id: string): Promise<PurchaseReturn> {
  const [row] = await db.update(purchaseReturns).set({
    status: 'requested', requestedAt: new Date(), failureReason: null, failedAt: null, waitingNotifiedAt: null,
    claimedBy: null, claimedByName: null, claimedAt: null, claimExpiresAt: null, updatedAt: new Date(),
  }).where(and(eq(purchaseReturns.id, id), inArray(purchaseReturns.status, ['failed', 'open']))).returning();
  if (!row) throw conflict('Only a return GrokBot could not do (or one still to do) can be sent again.', 'bad_status');
  await emitRequested(db, row);
  return row;
}

// ---------- GrokBot: ready, claim, report ----------

export async function getReturnRow(db: Db, id: string): Promise<PurchaseReturn> {
  const [row] = await db.select().from(purchaseReturns).where(eq(purchaseReturns.id, id));
  if (!row) throw notFound('That return does not exist.');
  return row;
}

const claimable = (claimant: Claimant, now: Date) => and(eq(purchaseReturns.status, 'requested'), or(
  isNull(purchaseReturns.claimedBy), lt(purchaseReturns.claimExpiresAt, now), eq(purchaseReturns.claimedBy, claimant.key),
));

/** Requested returns GrokBot may take now: unclaimed, the claim ran out, or this caller's own. */
export async function readyReturns(db: Db, claimant: Claimant): Promise<PurchaseReturn[]> {
  return db.select().from(purchaseReturns).where(claimable(claimant, new Date())).orderBy(purchaseReturns.requestedAt).limit(50);
}

export async function claimReturn(db: Db, id: string, claimant: Claimant): Promise<PurchaseReturn> {
  const settings = await getPurchasingSettings(db);
  const now = new Date();
  const [row] = await db.update(purchaseReturns).set({
    claimedBy: claimant.key, claimedByName: claimant.name, claimedAt: now, claimExpiresAt: new Date(now.getTime() + settings.claimMinutes * 60_000), updatedAt: now,
  }).where(and(eq(purchaseReturns.id, id), claimable(claimant, now))).returning();
  if (!row) {
    const r = await getReturnRow(db, id);
    if (r.status === 'requested') throw conflict(`Already claimed by ${r.claimedByName ?? 'another bot'} until ${r.claimExpiresAt?.toISOString()}.`, 'already_claimed');
    throw conflict(`This return can't be claimed: it is "${RETURN_STATUS_LABELS[r.status] ?? r.status}". Only requested returns wait for a label.`, 'not_requested');
  }
  if (row.orderId) await addEvent(db, row.orderId, 'return', { name: claimant.name, kind: 'bot' }, `Return of ${row.itemName} claimed by ${claimant.name} for ${settings.claimMinutes} minutes.`);
  return row;
}

function requireClaim(r: PurchaseReturn, claimant: Claimant) {
  if (r.status !== 'requested' || r.claimedBy !== claimant.key) {
    throw conflict(r.status === 'requested' && r.claimedBy ? 'Another bot holds this return.' : `Claim the return first (it is "${RETURN_STATUS_LABELS[r.status] ?? r.status}").`, 'not_claimed');
  }
}

/** Who hears about a return: the person who asked, and Ben (admins). */
async function requesterAndBen(db: Db, r: PurchaseReturn): Promise<string[]> {
  return [...new Set([...(r.requestedById ? [r.requestedById] : []), ...(await purchasingRecipients(db))])];
}

export const LABEL_TYPES = ['application/pdf', 'image/png', 'image/jpeg'] as const;
export const MAX_LABEL_BYTES = 3_000_000;

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
let labelFetch: FetchLike = (u, i) => fetch(u, i);
/** Tests hand in a fake; a label URL is downloaded once and stored privately. */
export function setLabelFetch(f: FetchLike | null) {
  labelFetch = f ?? ((u, i) => fetch(u, i));
}

function sniffType(data: Buffer): (typeof LABEL_TYPES)[number] | null {
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  return null;
}

/** Reads the label: base64 content, or an https URL downloaded once (size-limited, PDF/PNG/JPEG only). */
export async function readLabel(input: { base64?: string | null; url?: string | null; filename?: string | null; contentType?: string | null }): Promise<{ data: Buffer; contentType: (typeof LABEL_TYPES)[number]; filename: string }> {
  let data: Buffer;
  let declared = input.contentType ?? null;
  let filename = input.filename?.replace(/[\\/\r\n]/g, '_').slice(0, 200) || '';
  if (input.base64) {
    data = Buffer.from(input.base64.replace(/^data:[^,]*,/, ''), 'base64');
  } else if (input.url) {
    let url: URL;
    try {
      url = new URL(input.url);
    } catch {
      throw badRequest('The label link is not a valid URL.');
    }
    if (url.protocol !== 'https:' || url.username || url.password) throw badRequest('The label link must be https.');
    let res: Response;
    try {
      res = await labelFetch(url.toString(), { redirect: 'follow', signal: AbortSignal.timeout(15_000) });
    } catch {
      throw badRequest('The label link could not be downloaded.');
    }
    if (res.url && !res.url.startsWith('https:')) throw badRequest('The label link must stay on https.');
    if (!res.ok) throw badRequest(`The label link answered HTTP ${res.status}.`);
    const length = Number(res.headers.get('content-length') ?? 0);
    if (length > MAX_LABEL_BYTES) throw badRequest('The label must be under 3 MB.');
    data = Buffer.from(await res.arrayBuffer());
    declared = declared ?? (res.headers.get('content-type') ?? '').split(';')[0]!.trim();
    if (!filename) filename = decodeURIComponent(url.pathname.split('/').pop() ?? '').replace(/[\\/\r\n]/g, '_').slice(0, 200);
  } else {
    throw badRequest('Send the label: labelBase64 (with labelFilename and labelContentType) or labelUrl.');
  }
  if (!data.length) throw badRequest('The label is empty.');
  if (data.length > MAX_LABEL_BYTES) throw badRequest('The label must be under 3 MB.');
  const sniffed = sniffType(data);
  if (!sniffed) throw badRequest('The label must be a PDF, PNG or JPEG.');
  // The bytes decide the type (a wrong header or contentType never stores an HTML page as a "PDF").
  if (declared && !(LABEL_TYPES as readonly string[]).includes(declared) && !/octet-stream/.test(declared)) throw badRequest('The label must be a PDF, PNG or JPEG.');
  const ext = sniffed === 'application/pdf' ? 'pdf' : sniffed === 'image/png' ? 'png' : 'jpg';
  return { data, contentType: sniffed, filename: filename || `return-label.${ext}` };
}

export interface LabelReport {
  rmaNumber?: string | null;
  method?: string | null;
  windowEndsOn?: string | null;
  carrier?: string | null;
  trackingNumber?: string | null;
  instructions?: string | null;
  label: { base64?: string | null; url?: string | null; filename?: string | null; contentType?: string | null };
}

/** Serialize byte-for-byte copies across the two workflows. The legacy workflow may
 * still share one vendor label among its own items in a single shipment. */
export async function guardReturnLabel(tx: Db, digest: string, fromNative: boolean) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${digest}, 74))`);
  const used = await tx.execute(sql`select id from purchasing.native_returns where label_sha=${digest}`);
  if (used.rows.length) throw conflict('This label is already attached to another return.');
  if (fromNative) {
    const [legacy] = await tx.select({ id: files.id }).from(files).where(and(
      eq(files.module, 'purchasing'), eq(files.entity, 'purchase_return'), eq(files.sha256, digest))).limit(1);
    if (legacy) throw conflict('This label is already attached to another return.');
  }
}

export async function reportLabel(db: Db, id: string, claimant: Claimant, report: LabelReport, uploadedById: string | null): Promise<PurchaseReturn> {
  const r = await getReturnRow(db, id);
  requireClaim(r, claimant);
  const label = await readLabel(report.label);
  const file = await db.transaction(async tx => {
    await guardReturnLabel(tx, sha256(label.data), false);
    return saveFile(tx, { module: 'purchasing', filename: label.filename, contentType: label.contentType, data: label.data, entity: 'purchase_return', entityId: r.id, uploadedById: uploadedById ?? undefined });
  });
  const now = new Date();
  const tracking = report.trackingNumber ? normalizeTracking(report.trackingNumber) : null;
  const [row] = await db.update(purchaseReturns).set({
    status: 'label_ready', labelFileId: file.id, labelReportedAt: now, labelReportedByName: claimant.name,
    rmaNumber: report.rmaNumber?.trim() || r.rmaNumber, method: report.method ?? r.method, windowEndsOn: report.windowEndsOn ?? r.windowEndsOn,
    carrier: tracking ? detectCarrier(tracking, report.carrier) : report.carrier?.trim() || r.carrier, trackingNumber: tracking ?? r.trackingNumber,
    instructions: report.instructions?.trim() || r.instructions, claimExpiresAt: null, updatedAt: now,
  }).where(eq(purchaseReturns.id, r.id)).returning();
  if (row!.trackingNumber) await ensureReturnPackage(db, row!, uploadedById);
  if (row!.orderId) await addEvent(db, row!.orderId, 'return', { name: claimant.name, kind: 'bot' }, `Return label ready for ${row!.itemName}${row!.rmaNumber ? ` (RMA ${row!.rmaNumber})` : ''}.`);
  await notify(db, {
    userIds: await requesterAndBen(db, row!), module: 'purchasing', kind: 'return_label_ready',
    title: `Return label ready for ${row!.itemName}`,
    body: [row!.vendor, row!.rmaNumber ? `RMA ${row!.rmaNumber}` : null, row!.instructions].filter(Boolean).join(' · ') || 'Open it to print the label.',
    url: `/protrack/returns/${row!.id}`, dedupeKey: `purchasing:return-label:${row!.id}:${file.id}`,
  });
  return (await getReturnRow(db, r.id));
}

export async function reportReturnFailed(db: Db, id: string, claimant: Claimant, reason: string): Promise<PurchaseReturn> {
  const r = await getReturnRow(db, id);
  requireClaim(r, claimant);
  const now = new Date();
  const [row] = await db.update(purchaseReturns).set({ status: 'failed', failureReason: reason, failedAt: now, claimExpiresAt: null, updatedAt: now }).where(eq(purchaseReturns.id, r.id)).returning();
  if (row!.orderId) await addEvent(db, row!.orderId, 'return', { name: claimant.name, kind: 'bot' }, `GrokBot could not get a return label for ${row!.itemName}: ${reason}`);
  await notify(db, {
    userIds: await requesterAndBen(db, row!), module: 'purchasing', kind: 'return_failed',
    title: `GrokBot could not get a return label for ${row!.itemName}`, body: reason, url: `/protrack/returns/${row!.id}`,
    dedupeKey: `purchasing:return-failed:${row!.id}:${now.getTime()}`,
  });
  return row!;
}

export interface ReturnUpdate {
  status: 'sent' | 'refund_pending' | 'refunded';
  trackingNumber?: string | null;
  carrier?: string | null;
  refundCents?: number | null;
  note?: string | null;
}

/** Later news from GrokBot: shipped, refund pending, refunded (the amount only from an admin's token). */
export async function reportReturnUpdate(db: Db, id: string, p: Principal, claimant: Claimant, u: ReturnUpdate): Promise<PurchaseReturn> {
  const r = await getReturnRow(db, id);
  if (['requested', 'closed'].includes(r.status)) throw conflict(`This return is "${RETURN_STATUS_LABELS[r.status]}": report the label first.`, 'bad_status');
  if (u.refundCents != null && !p.isAdmin) throw forbidden('Refund amounts are for admins: report it from a token on an admin account.');
  const now = new Date();
  const tracking = u.trackingNumber ? normalizeTracking(u.trackingNumber) : null;
  const set: Partial<PurchaseReturn> = { status: u.status, updatedAt: now };
  if (tracking) { set.trackingNumber = tracking; set.carrier = detectCarrier(tracking, u.carrier); }
  if (u.status === 'sent' && !r.shippedAt) { set.shippedAt = now; set.shippedByName = claimant.name; }
  if (u.refundCents != null) set.refundReceivedCents = u.refundCents;
  if (u.note) set.notes = [r.notes, `${claimant.name}: ${u.note}`].filter(Boolean).join('\n').slice(0, 2000);
  const [row] = await db.update(purchaseReturns).set(set).where(eq(purchaseReturns.id, r.id)).returning();
  if (row!.trackingNumber && ['sent', 'refund_pending'].includes(row!.status)) await ensureReturnPackage(db, row!, p.userId);
  if (row!.orderId) await addEvent(db, row!.orderId, 'return', { name: claimant.name, kind: 'bot' }, `Return of ${row!.itemName}: ${RETURN_STATUS_LABELS[u.status]}.`);
  return getReturnRow(db, r.id);
}

// ---------- A person: dropped off / shipped ----------

export async function markShipped(db: Db, id: string, actor: Actor, input: { trackingNumber?: string | null; carrier?: string | null }): Promise<PurchaseReturn> {
  const r = await getReturnRow(db, id);
  if (['refunded', 'closed'].includes(r.status)) throw conflict('This return is finished.', 'bad_status');
  const tracking = input.trackingNumber ? normalizeTracking(input.trackingNumber) : r.trackingNumber;
  if (tracking && (tracking.length < 8 || tracking.length > 40)) throw badRequest('That does not look like a tracking number.');
  const now = new Date();
  const [row] = await db.update(purchaseReturns).set({
    status: 'sent', shippedAt: r.shippedAt ?? now, shippedByName: actor.name, trackingNumber: tracking,
    carrier: tracking ? detectCarrier(tracking, input.carrier ?? r.carrier) : input.carrier ?? r.carrier,
    claimExpiresAt: null, updatedAt: now,
  }).where(eq(purchaseReturns.id, r.id)).returning();
  if (row!.trackingNumber) await ensureReturnPackage(db, row!, actor.userId ?? null);
  if (row!.orderId) await addEvent(db, row!.orderId, 'return', actor, `Return of ${row!.itemName} dropped off / shipped by ${actor.name}${tracking ? ` (tracking ${tracking})` : ''}.`);
  return (await getReturnRow(db, r.id));
}

/**
 * The return's shipment as a ProTrack package marked as a return (outbound): it stays out of the receiving feed
 * and shows on ProTrack's Returns tab. Searches by tracking number first (one package per number).
 */
export async function ensureReturnPackage(db: Db, r: PurchaseReturn, actorUserId: string | null): Promise<string | null> {
  if (!r.trackingNumber) return null;
  let [pkg] = await db.select().from(packages).where(eq(packages.trackingNumber, r.trackingNumber)).limit(1);
  if (!pkg) {
    const owner = await protrackOwnerFor(db, actorUserId ?? r.requestedById);
    if (!owner) return null;
    const carrier = (['ups', 'fedex', 'usps', 'amazon'].includes(r.carrier ?? '') ? r.carrier : 'other') as Carrier;
    [pkg] = await db.insert(packages).values({
      userId: owner, trackingNumber: r.trackingNumber, carrier, isReturn: true,
      name: withItemQuantity(r.itemName, r.quantity),
      description: `Return to ${r.vendor ?? 'the vendor'}${r.rmaNumber ? ` · RMA ${r.rmaNumber}` : ''}`,
      status: 'pending', poNumber: r.rmaNumber ?? r.poName, deliveryLocation: r.vendor, fromEmail: false,
    }).onConflictDoNothing().returning();
    if (!pkg) [pkg] = await db.select().from(packages).where(eq(packages.trackingNumber, r.trackingNumber)).limit(1);
  } else if (!pkg.isReturn) {
    [pkg] = await db.update(packages).set({ isReturn: true, lastUpdated: new Date() }).where(eq(packages.id, pkg.id)).returning();
  }
  if (!pkg) return null;
  if (r.packageId !== pkg.id) await db.update(purchaseReturns).set({ packageId: pkg.id, updatedAt: new Date() }).where(eq(purchaseReturns.id, r.id));
  return pkg.id;
}

/** The carrier delivered a return package: the return is "delivered to the vendor, waiting for the refund". */
export async function returnPackageDelivered(db: Db, pkg: Pick<Package, 'id' | 'actualDelivery'>): Promise<number> {
  const rows = await db.update(purchaseReturns).set({ status: 'refund_pending', deliveredAt: pkg.actualDelivery ?? new Date(), updatedAt: new Date() })
    .where(and(eq(purchaseReturns.packageId, pkg.id), isNull(purchaseReturns.deliveredAt), inArray(purchaseReturns.status, ['label_ready', 'sent', 'open', 'requested', 'failed'])))
    .returning();
  for (const r of rows) {
    if (r.orderId) await addEvent(db, r.orderId, 'return', { name: 'Carrier', kind: 'carrier' }, `Return of ${r.itemName} delivered to ${r.vendor ?? 'the vendor'}: waiting for the refund.`);
  }
  return rows.length;
}

// ---------- Waiting too long ----------

/** Ben hears once per request when a requested return still has no label after the setting (default 30 min). */
export async function checkWaitingReturns(db: Db, now = new Date()): Promise<number> {
  const settings = await getPurchasingSettings(db);
  const cutoff = new Date(now.getTime() - settings.returnLabelWaitMinutes * 60_000);
  const rows = await db.update(purchaseReturns).set({ waitingNotifiedAt: now })
    .where(and(eq(purchaseReturns.status, 'requested'), isNull(purchaseReturns.waitingNotifiedAt), lt(purchaseReturns.requestedAt, cutoff))).returning();
  if (!rows.length) return 0;
  const admins = await purchasingRecipients(db);
  for (const r of rows) {
    const handoff = await handoffFor(db, r);
    await notify(db, {
      userIds: admins, module: 'purchasing', kind: 'return_waiting',
      title: `No return label yet for ${r.itemName}`,
      body: `Requested ${Math.round((now.getTime() - (r.requestedAt?.getTime() ?? now.getTime())) / 60_000)} minutes ago.${handoff?.held ? ` Held: ${handoff.held}.` : ''}`,
      url: `/protrack/returns/${r.id}`, dedupeKey: `purchasing:return-waiting:${returnPushKey(r)}`,
    });
  }
  return rows.length;
}

// ---------- Views ----------

export interface Handoff { status: string; held: string | null; sentAt: string | null; error: string | null }

export async function handoffFor(db: Db, r: PurchaseReturn): Promise<Handoff | null> {
  if (!r.requestedAt) return null;
  const [f] = await db.select().from(automationFirings).where(and(eq(automationFirings.rule, RETURN_PUSH_RULE), eq(automationFirings.dedupeKey, returnPushKey(r))));
  if (!f) return null;
  return { status: f.status, held: f.status === 'held' ? String(f.detail?.heldReason ?? 'held') : null, sentAt: f.sentAt?.toISOString() ?? null, error: f.error };
}

export async function shipFromFor(db: Db, r: PurchaseReturn): Promise<ShipToAddress> {
  if (r.shipFrom) return r.shipFrom;
  return (await getBusinessRules(db)).shipTo.primary as ShipToAddress;
}

/** A return for the screens: refund amounts only for admins (D-39). */
export function returnView(p: Principal, x: PurchaseReturn, extra: { handoff?: Handoff | null; label?: { id: string; filename: string; contentType: string; url: string } | null } = {}) {
  const money = p.isAdmin;
  return {
    ...x,
    refundExpectedCents: money ? x.refundExpectedCents : null, refundReceivedCents: money ? x.refundReceivedCents : null, refundHidden: !money,
    claimedBy: undefined,
    statusLabel: RETURN_STATUS_LABELS[x.status] ?? x.status,
    preferredMethodLabel: x.preferredMethod ? METHOD_LABELS[x.preferredMethod] ?? x.preferredMethod : null,
    handoff: extra.handoff ?? null,
    label: extra.label ?? null,
  };
}

export async function labelFileFor(db: Db, r: PurchaseReturn) {
  if (!r.labelFileId) return null;
  const [f] = await db.select({ id: files.id, filename: files.filename, contentType: files.contentType }).from(files).where(eq(files.id, r.labelFileId));
  return f ? { ...f, url: `/api/files/${f.id}` } : null;
}

export async function fullReturnView(db: Db, p: Principal, r: PurchaseReturn) {
  return returnView(p, r, { handoff: await handoffFor(db, r), label: await labelFileFor(db, r) });
}

onReturnPackageDelivered(async (pkg) => {
  const { getDb } = await import('../db');
  await returnPackageDelivered(getDb(), pkg);
});
