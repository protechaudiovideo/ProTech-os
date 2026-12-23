// Purchasing (plan 5.4; decisions D-37, D-39, D-41; docs/features/purchasing.md, PUR-xxx). Its own `purchasing`
// schema. ProTech OS PREPARES orders and GrokBot PLACES them through MCP tools and reports proof back; the app
// never places, pays or sends anything by itself.
//  - job_flags: per materials list (projects.projects): the manual "deposit cleared" and "accepted" switches (until
//    invoicing exists), and the install date last seen, so a moved date flags open orders.
//  - requests: what a job (or the business) needs bought: shortages, Mike's own requests, a technician's
//    "needed" flag (waiting for Mike or Ben), bot requests.
//  - orders: one per vendor per job batch, with PO name, ship-to, payment and courier notes, approval, the
//    GrokBot claim, the placed report (order number, total, ship method, proof) and the differences found.
//  - order_lines: the lines of an order, linked to the Projects equipment line they buy for.
//  - order_events: the order's history and proof (who did what, with evidence).
//  - shipments: tracking numbers of an order (from GrokBot, vendor emails or by hand), with the ProTrack package.
//  - vendor_emails: forwarded vendor confirmation and shipping emails, matched to orders or left for review.
//  - returns: the returns / RMA tracker (window, method, label, refund check).
//  - payment_runs: the proposed vendor payment run for the 16th (nothing is paid by the app).
//  - settings: purchasing thresholds (one row).
import { sql } from 'drizzle-orm';
import { boolean, date, index, integer, jsonb, pgSchema, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { projects as coreProjects } from './core';

export const purchasing = pgSchema('purchasing');

const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

export const PURCHASE_REQUEST_SOURCES = ['shortage', 'manual', 'technician', 'daily_report', 'bot'] as const;
export type PurchaseRequestSource = (typeof PURCHASE_REQUEST_SOURCES)[number];
/** flagged = a technician's "needed" flag waiting for Mike or Ben; open = ready to go on an order. */
export const PURCHASE_REQUEST_STATUSES = ['flagged', 'open', 'on_order', 'cancelled'] as const;
export type PurchaseRequestStatus = (typeof PURCHASE_REQUEST_STATUSES)[number];

export const PURCHASE_ORDER_STATUSES = [
  'prepared', 'needs_approval', 'approved', 'claimed', 'placed', 'shipped', 'partial', 'received', 'failed', 'declined', 'cancelled',
] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

/**
 * requested = asked in ProTech OS and handed to GrokBot (Remy), waiting for the label; failed = GrokBot could not get
 * a label (a person takes over or sends it again). The others are the tracker's statuses (PUR-101).
 */
export const RETURN_STATUSES = ['requested', 'open', 'label_ready', 'sent', 'refund_pending', 'refunded', 'closed', 'failed'] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];
/** Returns still in play (not refunded or closed): the duplicate guard and the default list. */
export const OPEN_RETURN_STATUSES = ['requested', 'open', 'label_ready', 'sent', 'refund_pending', 'failed'] as const;
export const RETURN_METHODS = ['ship_back', 'drop_off', 'vendor_pickup', 'rma_replacement', 'keep'] as const;
/** Why it goes back (the "Request a return" box). */
export const RETURN_REASON_KINDS = ['wrong_item', 'damaged', 'not_needed', 'defective', 'other'] as const;
export type ReturnReasonKind = (typeof RETURN_REASON_KINDS)[number];
/** How Ben would like it to go back: a method, or "Remy decides". */
export const RETURN_PREFERRED_METHODS = ['remy_decides', ...RETURN_METHODS] as const;
/** What the request was picked from: a purchasing order line, a Projects equipment line, a ProTrack package, or typed in. */
export const RETURN_SOURCES = ['order_line', 'project_item', 'package', 'free'] as const;
export type ReturnSource = (typeof RETURN_SOURCES)[number];

export const jobFlags = purchasing.table('job_flags', {
  /** projects.projects.id (the job's materials list). */
  projectId: text('project_id').primaryKey(),
  coreProjectId: uuid('core_project_id').references(() => coreProjects.id, { onDelete: 'set null' }),
  /** Set by the deposit timestamp trigger, never inferred from a later job assignment. */
  depositCustomerId: uuid('deposit_customer_id'),
  depositClearedAt: timestamp('deposit_cleared_at', { withTimezone: true }),
  depositClearedByName: text('deposit_cleared_by_name'),
  /** For hand-made lists: a person confirms the project is accepted (D-Tools jobs count as accepted). */
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  acceptedByName: text('accepted_by_name'),
  /** The install date seen when orders were last checked (yyyy-mm-dd). */
  lastInstallDate: date('last_install_date'),
  installDateMovedAt: timestamp('install_date_moved_at', { withTimezone: true }),
  previousInstallDate: date('previous_install_date'),
  updatedAt: updatedAt(),
});

export const purchaseRequests = purchasing.table(
  'requests',
  {
    id: id(),
    /** projects.projects.id; null = not for a job ("Business Expenses"). */
    projectId: text('project_id'),
    /** projects.items.id when the request buys for a job line (quoted); null = not in the accepted scope. */
    projectItemId: text('project_item_id'),
    coreProjectId: uuid('core_project_id').references(() => coreProjects.id, { onDelete: 'set null' }),
    source: text('source').notNull().$type<PurchaseRequestSource>(),
    status: text('status').notNull().default('open').$type<PurchaseRequestStatus>(),
    itemName: text('item_name').notNull(),
    brand: text('brand'),
    partNumber: text('part_number'),
    quantity: integer('quantity').notNull(),
    /** Expected dealer cost per unit, cents (null = not known). Never shown to field roles. */
    unitCostCents: integer('unit_cost_cents'),
    isSundry: boolean('is_sundry').notNull().default(false),
    /** Vendor picked by the routing rules or by a person. */
    vendor: text('vendor'),
    note: text('note'),
    neededBy: date('needed_by'),
    requestedById: uuid('requested_by_id'),
    requestedByName: text('requested_by_name'),
    /** admin | project_manager | technician | bot | other: used by the approval rules (D-41). */
    requestedByRole: text('requested_by_role'),
    issueRef: text('issue_ref'),
    purpose: text('purpose').$type<'standard' | 'unexpected' | 'substitution' | 'test'>().notNull().default('standard'),
    ancillaryCents: integer('ancillary_cents').notNull().default(0),
    orderId: uuid('order_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('purchase_requests_project_idx').on(t.projectId, t.status),
    // One open request per job line at a time.
    uniqueIndex('purchase_requests_item_open_unique').on(t.projectItemId).where(sql`${t.projectItemId} is not null and ${t.status} in ('flagged', 'open')`),
  ],
);

export interface OrderMismatch {
  kind: 'extra_line' | 'missing_line' | 'quantity' | 'substitution' | 'ship_method' | 'total' | 'order_number' | 'backordered' | 'call_for_price' | 'price' | 'other';
  message: string;
  /** Money details are hidden from viewers who may not see them. */
  money?: boolean;
}

export interface ShipToAddress { name: string; line1: string; line2?: string; city: string; state: string; postalCode: string }

export const purchaseOrders = purchasing.table(
  'orders',
  {
    id: id(),
    /** Small running number for people ("Order 12"), never a code. */
    number: integer('number').generatedAlwaysAsIdentity(),
    projectId: text('project_id'),
    coreProjectId: uuid('core_project_id').references(() => coreProjects.id, { onDelete: 'set null' }),
    jobName: text('job_name'),
    customerName: text('customer_name'),
    vendor: text('vendor').notNull(),
    /** The routing rule's later steps, for GrokBot when the first vendor can't supply. */
    vendorFallbacks: jsonb('vendor_fallbacks').$type<string[]>().notNull().default([]),
    vendorNote: text('vendor_note'),
    poName: text('po_name').notNull(),
    shipToKind: text('ship_to_kind').notNull().default('primary'), // primary | site
    shipToLabel: text('ship_to_label').notNull(),
    shipToAddress: jsonb('ship_to_address').$type<ShipToAddress | null>(),
    courier: boolean('courier').notNull().default(false),
    courierNote: text('courier_note'),
    paymentNote: text('payment_note'),
    expectedShipMethod: text('expected_ship_method'),
    installDate: date('install_date'),
    orderBy: date('order_by'),
    status: text('status').notNull().default('prepared').$type<PurchaseOrderStatus>(),
    /** Approved lines total at prepare time (cents; dealer cost). */
    approvedTotalCents: integer('approved_total_cents'),
    /** Why the order needs Ben (plain language). Empty when it passed every gate. */
    approvalReasons: jsonb('approval_reasons').$type<string[]>().notNull().default([]),
    reviewBasis: text('review_basis'),
    earlyApproval: jsonb('early_approval').$type<{ projectId: string; actorId: string; actor: string; at: string; evidence: string; scope: string; depositVersion:string }>(),
    uncertainAt: timestamp('uncertain_at', { withTimezone: true }),
    uncertainReason: text('uncertain_reason'),
    approvalNotice: boolean('approval_notice').notNull().default(false),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvedByName: text('approved_by_name'),
    approvedAuto: boolean('approved_auto').notNull().default(false),
    declinedAt: timestamp('declined_at', { withTimezone: true }),
    declinedByName: text('declined_by_name'),
    decisionNote: text('decision_note'),
    /** GrokBot's claim: who (token id or user id) and until when. */
    claimedBy: text('claimed_by'),
    claimedByName: text('claimed_by_name'),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    claimExpiresAt: timestamp('claim_expires_at', { withTimezone: true }),
    vendorOrderNumber: text('vendor_order_number'),
    placedTotalCents: integer('placed_total_cents'),
    shipMethod: text('ship_method'),
    placedAt: timestamp('placed_at', { withTimezone: true }),
    placedByName: text('placed_by_name'),
    confirmationText: text('confirmation_text'),
    confirmationUrl: text('confirmation_url'),
    confirmationFileId: uuid('confirmation_file_id'),
    failureReason: text('failure_reason'),
    mismatches: jsonb('mismatches').$type<OrderMismatch[]>().notNull().default([]),
    /** none | open | accepted */
    mismatchStatus: text('mismatch_status').notNull().default('none'),
    mismatchResolvedByName: text('mismatch_resolved_by_name'),
    /** Set when the job's install date moved while this order was open. */
    dateMovedAt: timestamp('date_moved_at', { withTimezone: true }),
    dateMovedNote: text('date_moved_note'),
    createdById: uuid('created_by_id'),
    createdByName: text('created_by_name'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('purchase_orders_status_idx').on(t.status), index('purchase_orders_project_idx').on(t.projectId), index('purchase_orders_vendor_number_idx').on(t.vendorOrderNumber)],
);

export const purchaseOrderLines = purchasing.table(
  'order_lines',
  {
    id: id(),
    orderId: uuid('order_id').notNull().references(() => purchaseOrders.id, { onDelete: 'cascade' }),
    requestId: uuid('request_id'),
    projectItemId: text('project_item_id'),
    itemName: text('item_name').notNull(),
    brand: text('brand'),
    partNumber: text('part_number'),
    quantity: integer('quantity').notNull(),
    unitCostCents: integer('unit_cost_cents'),
    isSundry: boolean('is_sundry').notNull().default(false),
    /** Quoted = in the accepted scope (a job line). */
    quoted: boolean('quoted').notNull().default(false),
    /** What GrokBot reported for this line. */
    placedQuantity: integer('placed_quantity'),
    placedUnitCostCents: integer('placed_unit_cost_cents'),
    receivedQuantity: integer('received_quantity').notNull().default(0),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [index('purchase_order_lines_order_idx').on(t.orderId)],
);

export const purchaseOrderEvents = purchasing.table(
  'order_events',
  {
    id: id(),
    orderId: uuid('order_id').notNull().references(() => purchaseOrders.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    /** person | bot | system | email | carrier */
    actorKind: text('actor_kind').notNull(),
    actorName: text('actor_name'),
    summary: text('summary').notNull(),
    data: jsonb('data'),
    createdAt: createdAt(),
  },
  (t) => [index('purchase_order_events_order_idx').on(t.orderId, t.createdAt)],
);

export const purchaseShipments = purchasing.table(
  'shipments',
  {
    id: id(),
    orderId: uuid('order_id').references(() => purchaseOrders.id, { onDelete: 'set null' }),
    trackingNumber: text('tracking_number').notNull(),
    carrier: text('carrier').notNull().default('other'),
    /** pre_transit | in_transit | out_for_delivery | delivered | exception | unknown */
    status: text('status').notNull().default('pre_transit'),
    estimatedDelivery: timestamp('estimated_delivery', { withTimezone: true }),
    lastEvent: text('last_event'),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    /** ProTrack package (protrack.packages.id). */
    packageId: text('package_id'),
    /** The tracking provider's own id (EasyPost tracker id). */
    providerId: text('provider_id'),
    source: text('source').notNull().default('grokbot'), // grokbot | email | person | webhook
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('purchase_shipments_tracking_unique').on(t.trackingNumber), index('purchase_shipments_order_idx').on(t.orderId)],
);

export const vendorEmails = purchasing.table(
  'vendor_emails',
  {
    id: id(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    fromAddress: text('from_address'),
    subject: text('subject'),
    vendor: text('vendor'),
    /** confirmation | shipping | invoice | other */
    kind: text('kind').notNull().default('other'),
    orderNumbers: jsonb('order_numbers').$type<string[]>().notNull().default([]),
    totalCents: integer('total_cents'),
    tracking: jsonb('tracking').$type<Array<{ number: string; carrier: string }>>().notNull().default([]),
    poName: text('po_name'),
    /** The email text (HTML converted to text), capped. */
    bodyText: text('body_text'),
    /** sha256 of from + subject + body: the same email forwarded twice is stored once. */
    contentHash: text('content_hash').notNull(),
    matchedOrderId: uuid('matched_order_id').references(() => purchaseOrders.id, { onDelete: 'set null' }),
    /** matched | unmatched | dismissed */
    status: text('status').notNull().default('unmatched'),
    notes: jsonb('notes').$type<string[]>().notNull().default([]),
    reviewedByName: text('reviewed_by_name'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('vendor_emails_hash_unique').on(t.contentHash), index('vendor_emails_status_idx').on(t.status)],
);

export const purchaseReturns = purchasing.table(
  'returns',
  {
    id: id(),
    orderId: uuid('order_id').references(() => purchaseOrders.id, { onDelete: 'set null' }),
    projectId: text('project_id'),
    jobName: text('job_name'),
    itemName: text('item_name').notNull(),
    quantity: integer('quantity').notNull().default(1),
    vendor: text('vendor'),
    reason: text('reason'),
    windowEndsOn: date('window_ends_on'),
    method: text('method').notNull().default('ship_back'),
    rmaNumber: text('rma_number'),
    labelFileId: uuid('label_file_id'),
    labelNote: text('label_note'),
    status: text('status').notNull().default('open').$type<ReturnStatus>(),
    refundExpectedCents: integer('refund_expected_cents'),
    refundReceivedCents: integer('refund_received_cents'),
    refundCheckedAt: timestamp('refund_checked_at', { withTimezone: true }),
    refundCheckedByName: text('refund_checked_by_name'),
    notes: text('notes'),
    createdByName: text('created_by_name'),
    // ----- Request a return (Ben, Dec 13): asked here, GrokBot (Remy) gets the label on the vendor's site -----
    /** What the request was picked from (null for returns made before requests existed). */
    source: text('source').$type<ReturnSource>(),
    orderLineId: uuid('order_line_id'),
    /** projects.items.id when picked from a job's equipment line. */
    projectItemId: text('project_item_id'),
    /** The vendor's order number (or the PO / invoice number on a job line), for GrokBot. */
    orderNumber: text('order_number'),
    orderDate: date('order_date'),
    poName: text('po_name'),
    reasonKind: text('reason_kind').$type<ReturnReasonKind>(),
    /** remy_decides or one of RETURN_METHODS. */
    preferredMethod: text('preferred_method'),
    /** Where it ships from; null = the business rules' primary address (NextFab). */
    shipFrom: jsonb('ship_from').$type<ShipToAddress | null>(),
    photoFileIds: jsonb('photo_file_ids').$type<string[]>().notNull().default([]),
    requestedById: uuid('requested_by_id'),
    requestedAt: timestamp('requested_at', { withTimezone: true }),
    /** GrokBot's claim: who (token id or user id) and until when. */
    claimedBy: text('claimed_by'),
    claimedByName: text('claimed_by_name'),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    claimExpiresAt: timestamp('claim_expires_at', { withTimezone: true }),
    labelReportedAt: timestamp('label_reported_at', { withTimezone: true }),
    labelReportedByName: text('label_reported_by_name'),
    /** Drop-off or pickup instructions from the vendor ("drop at any UPS store"). */
    instructions: text('instructions'),
    carrier: text('carrier'),
    trackingNumber: text('tracking_number'),
    /** The ProTrack package (protrack.packages.id) that follows the return to the vendor. */
    packageId: text('package_id'),
    failureReason: text('failure_reason'),
    failedAt: timestamp('failed_at', { withTimezone: true }),
    shippedAt: timestamp('shipped_at', { withTimezone: true }),
    shippedByName: text('shipped_by_name'),
    /** The carrier delivered it back to the vendor. */
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    /** Ben was told the label is late (once per request). */
    waitingNotifiedAt: timestamp('waiting_notified_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('purchase_returns_status_idx').on(t.status),
    index('purchase_returns_order_idx').on(t.orderId),
    index('purchase_returns_package_idx').on(t.packageId),
    // One open return per order line at a time (the duplicate guard).
    uniqueIndex('purchase_returns_line_open_unique').on(t.orderLineId)
      .where(sql`${t.orderLineId} is not null and ${t.status} in ('requested', 'open', 'label_ready', 'sent', 'refund_pending', 'failed')`),
  ],
);

export interface PaymentRunLine {
  siteId: string;
  vendor: string;
  kind: 'credit' | 'invoice';
  reference: string;
  dueDate: string | null;
  amountCents: number;
  /** Over the stop line: left for Ben to decide. */
  held: boolean;
}

export const paymentRuns = purchasing.table('payment_runs', {
  id: id(),
  /** The 16th this run is for (yyyy-mm-dd). */
  runDate: date('run_date').notNull(),
  /** Everything due through this date (the 15th of the next month). */
  throughDate: date('through_date').notNull(),
  lines: jsonb('lines').$type<PaymentRunLine[]>().notNull().default([]),
  invoicesCents: integer('invoices_cents').notNull().default(0),
  creditsCents: integer('credits_cents').notNull().default(0),
  totalCents: integer('total_cents').notNull().default(0),
  overStop: boolean('over_stop').notNull().default(false),
  /** Sites whose numbers are missing or old, so the proposal may be incomplete. */
  warnings: jsonb('warnings').$type<string[]>().notNull().default([]),
  /** proposed | approved | declined | superseded */
  status: text('status').notNull().default('proposed'),
  decidedByName: text('decided_by_name'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  createdByName: text('created_by_name'),
  createdAt: createdAt(),
});

export interface PurchasingSettingsValue {
  /** Placed total may be over the approved total by at most this percent before it is flagged. */
  totalTolerancePercent: number;
  /** Necessary unquoted parts approve themselves up to this order total (cents). */
  unquotedAutoLimitCents: number;
  /** Named items under this order total approve themselves, with a notice to Ben (cents). */
  namedItemNoticeLimitCents: number;
  /** How long GrokBot's claim on an order lasts (minutes). */
  claimMinutes: number;
  /** Ben hears once when a requested return has no label after this many minutes. */
  returnLabelWaitMinutes: number;
}

export const DEFAULT_PURCHASING_SETTINGS: PurchasingSettingsValue = {
  totalTolerancePercent: 3,
  unquotedAutoLimitCents: 10_000,
  namedItemNoticeLimitCents: 50_000,
  claimMinutes: 60,
  returnLabelWaitMinutes: 30,
};

export const purchasingSettings = purchasing.table('settings', {
  id: text('id').primaryKey().default('default'),
  value: jsonb('value').$type<Partial<PurchasingSettingsValue>>().notNull().default({}),
  updatedByName: text('updated_by_name'),
  updatedAt: updatedAt(),
});

export type PurchaseRequest = typeof purchaseRequests.$inferSelect;
export type PurchaseOrder = typeof purchaseOrders.$inferSelect;
export type PurchaseOrderLine = typeof purchaseOrderLines.$inferSelect;
export type PurchaseShipment = typeof purchaseShipments.$inferSelect;
export type VendorEmail = typeof vendorEmails.$inferSelect;
export type PurchaseReturn = typeof purchaseReturns.$inferSelect;
export type PaymentRun = typeof paymentRuns.$inferSelect;
