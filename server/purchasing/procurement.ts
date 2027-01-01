import { wirePurchase } from '../engineering/wire-purchase';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { isClientSupplied } from '@shared/projects/equipment-status';
import { productCheckHold } from '@shared/product-checks';
import { purchaseRequests, type PurchaseRequest, type PurchaseOrder, type PurchaseOrderLine } from '@shared/schema';
import type { BusinessRules } from '@shared/business-rules';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { getOperationsOwnerId } from '../access/owner';
import { conflict } from '../lib/http';
import { getBusinessRules } from '../rules/store';
import { getPurchasingSettings, loadJob, type JobContext } from './context';
import {
  availableFor,
  getContext,
  hasStockConflict,
  itemTimings,
  loadMaterials,
  matchedStock,
  matchesStock,
  materialBasis,
  norm,
  roomRecords,
  roomVisit,
} from './fulfillment-data';
import { isAllowance, jobLines, pendingByLine, purchaseNeed, stockConflictHold, timingFor, UNPLACED_ORDER_STATUSES } from './shortage';
import { requiresModelReview, routeLine, stockOnlyHold, vendorDef } from './vendors';
import { latestProductChecks, openProductChecks } from './product-check-data';

export const issueLimitCents = 50_000;
const dollars = (n: number) =>
  '$' + (n / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const purchaseCost = (r: PurchaseRequest) =>
  r.unitCostCents == null ? null : r.quantity * r.unitCostCents + r.ancillaryCents;
export function purchaseTotal(rows: PurchaseRequest[]) {
  if (rows.some((r) => purchaseCost(r) == null)) return null;
  const sum = rows.reduce((n, r) => n + purchaseCost(r)!, 0);
  if (!Number.isSafeInteger(sum) || sum > 2147483647)
    throw conflict('Check the order quantities and costs before proceeding.');
  return sum;
}
export function issueKey(r: PurchaseRequest) {
  const scope = r.coreProjectId || r.projectId || 'business';
  // Unclassified project extras stay together until a manager separates them.
  // Business expenses have no implicit client issue.
  return scope + '|' + (norm(r.issueRef) || (r.projectId ? 'unclassified' : r.id));
}
export async function relatedIssues(db: Db, requests: PurchaseRequest[]) {
  const unplanned = requests.filter((r) => r.source !== 'shortage' || r.purpose === 'unexpected');
  const totals = new Map<string, { rows: PurchaseRequest[]; total: number | null }>();
  if (!unplanned.length) return totals;
  const related = await db
    .select()
    .from(purchaseRequests)
    .where(
      and(
        ne(purchaseRequests.status, 'cancelled'),
        ne(purchaseRequests.source, 'shortage'),
        unplanned[0]!.coreProjectId
          ? eq(purchaseRequests.coreProjectId, unplanned[0]!.coreProjectId)
          : unplanned[0]!.projectId
            ? eq(purchaseRequests.projectId, unplanned[0]!.projectId)
            : isNull(purchaseRequests.projectId),
      ),
    )
    .orderBy(asc(purchaseRequests.id));
  for (const r of unplanned) {
    const key = issueKey(r);
    if (totals.has(key)) continue;
    const rows = related.filter((a) => issueKey(a) === key);
    totals.set(key, { rows, total: purchaseTotal(rows) });
  }
  return totals;
}
export function requestScope(rows: PurchaseRequest[]) {
  return sha256(
    JSON.stringify(
      [...rows]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((r) => [
          r.id,
          r.projectId,
          r.coreProjectId,
          r.projectItemId,
          r.itemName,
          r.partNumber,
          r.brand,
          r.source,
          r.vendor,
          r.quantity,
          r.unitCostCents,
          r.ancillaryCents,
          r.purpose,
          r.issueRef,
          r.requestedById,
          r.requestedByRole,
        ]),
    ),
  );
}

// The preview and any order prepared from it belong to one customer. Keep
// older unprefixed approvals readable. Conflicting evidence still holds them.
export function orderCustomer(job: JobContext) {
  return 'customer:' + sha256(JSON.stringify([job.projectId, job.coreProjectId, job.customer?.id ?? null])) + ':';
}

type LinkedItem = { projectItemId: string | null };

function itemIds(rows: LinkedItem[]) {
  return [...new Set(rows.flatMap(r => r.projectItemId ? [r.projectItemId] : []))].sort();
}

// Projects and room custody lock the materials row before the item advisory lock.
// Acquire those same transaction locks in stable order, batching multi-item carts.
export async function lockPurchaseItems(db: Db, rows: LinkedItem[]) {
  const ids = itemIds(rows);
  if (!ids.length) return;
  const list = sql.join(ids.map(id => sql`${id}`), sql`,`);
  await db.execute(sql`select id from projects.items where id in (${list}) order by id for update`);
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(item)::bigint)
    from (select unnest(array[${list}]::text[]) as item order by item) ordered`);
}

// An approval predating a resolved check is stale, even if the SKU is unchanged.
// Do not add anything to existing approval hashes for never-flagged items.
async function productRevision(db: Db, ids: string[]) {
  const latest = await latestProductChecks(db, ids);
  if (!latest.size) return '';
  return sha256(JSON.stringify(ids.flatMap(id => {
    const row = latest.get(id);
    return row ? [[id, row.id, row.resolutionId]] : [];
  })));
}

export async function previewBasis(db: Db, rows: PurchaseRequest[], job: JobContext | null) {
  return sha256((job ? orderCustomer(job) : '') + requestScope(rows) + await productRevision(db, itemIds(rows)));
}

// A reversed or rebuilt acceptance payment needs a fresh owner decision.
export async function depositVersion(db: Db, job: JobContext) {
  const payments = job.coreProjectId
    ? (
        await db.execute(sql`
    select id,amount_cents,paid_cents,paid_at,archived_at,updated_at from core.invoice_milestones
    where job_id=${job.coreProjectId} and trigger='acceptance' order by id`)
      ).rows
    : [];
  return sha256(JSON.stringify([job.projectId, job.coreProjectId, job.flags?.depositClearedAt, payments]));
}

export async function orderWindow(db: Db, job: JobContext | null, rows: PurchaseRequest[], rules: BusinessRules) {
  const timings = await itemTimings(
    db,
    rows.map((r) => r.projectItemId).filter((id): id is string => !!id),
    job?.coreProjectId ?? null,
    job?.installDate ?? null,
    rules,
  );
  const base = timingFor(job?.installDate ?? null, rules);
  const windows = rows.map((r) => (r.projectItemId ? (timings.get(r.projectItemId) ?? base) : base));
  const earliest = windows.sort((a, b) => (a.orderBy ?? '9999').localeCompare(b.orderBy ?? '9999'))[0] ?? base;
  const timing = timingFor(earliest.installDate, rules);
  return {
    ...timing,
    orderBy: earliest.orderBy,
    returnRisk: [...timings.values()].some((t) => t.returnRisk),
    visitHold: [...timings.values()].some((t) => t.hold),
    cleared: !!job?.installDateCleared && windows.some((w) => !w.installDate),
  };
}

// Keep the acceptance, payment and request rows stable during the final claim.
// The current job and evidence are read after locks are acquired.
export async function lockPurchaseContext(db: Db, order: PurchaseOrder) {
  if (order.projectId) {
    await db.execute(sql`select id from projects.projects where id=${order.projectId} for share`);
    await db.execute(sql`select project_id from purchasing.job_flags where project_id=${order.projectId} for share`);
  }
  if (order.coreProjectId) {
    const id = order.coreProjectId;
    // Serialize with room-plan edits and a first schedule insert as well as
    // edits of an existing schedule. Re-read timing only after these locks.
    await db.execute(sql`select pg_advisory_xact_lock_shared(hashtext(${'visits:' + id}))`);
    await db.execute(sql`select id from core.projects where id=${id} for update`);
    if (order.shipToKind === 'site') {
      await db.execute(sql`select site.id from core.properties site join core.projects job
        on job.property_id=site.id and job.customer_id=site.customer_id where job.id=${id} for share of site`);
    }
    await db.execute(
      sql`select id from core.invoice_milestones where job_id=${id} and trigger='acceptance' and archived_at is null order by id for share`,
    );
    await db.execute(sql`select job_id from core.job_lifecycle where job_id=${id} for share`);
  }
}

export async function procurementCheck(db: Db, order: PurchaseOrder, lines: PurchaseOrderLine[], lock = false) {
  if (lock) await lockPurchaseContext(db, order);
  const rules = await getBusinessRules(db);
  const settings = await getPurchasingSettings(db);
  const holds: string[] = [];
  const review: string[] = [];
  let notice = false;
  const ids = lines.flatMap((l) => (l.requestId ? [l.requestId] : []));
  const fetch = db
    .select()
    .from(purchaseRequests)
    .where(inArray(purchaseRequests.id, ids))
    .orderBy(asc(purchaseRequests.id));
  const requests = ids.length ? await (lock ? fetch.for('share') : fetch) : [];
  if (lock) await lockPurchaseItems(db, lines);
  const linkedIds = itemIds(lines);
  if ((await openProductChecks(db, linkedIds)).size) holds.push(productCheckHold);
  const revision = await productRevision(db, linkedIds);
  const scope = requestScope(requests);
  const job = order.projectId ? await loadJob(db, order.projectId) : null;
  // Recheck the saved destination on approval, claim and checkout. A site
  // correction must not silently redirect an already prepared order.
  if (order.shipToKind === 'site') {
    const fields = ['name', 'line1', 'line2', 'city', 'state', 'postalCode'] as const;
    if (!job?.siteAddress || !order.shipToAddress ||
        fields.some(key => norm(job.siteAddress?.[key]) !== norm(order.shipToAddress?.[key]))) {
      holds.push('Verify the installation site on this job and reselect the shipping address before checkout.');
    }
  }
  const identity = order.reviewBasis?.startsWith('customer:') ? order.reviewBasis.split(':').slice(0, 2).join(':') + ':' : '';
  if (order.projectId || order.coreProjectId) {
    if (!job || !job.active || !job.accepted || order.coreProjectId !== job.coreProjectId)
      holds.push(job?.purchaseHold ?? 'Verify the active accepted job and materials link.');
    else if (job.customerConflict || (identity && identity !== orderCustomer(job)))
      holds.push('Review the original customer and job before checkout.');
    else if (
      !job.depositCleared &&
      !(
        order.earlyApproval?.projectId === job.projectId &&
        order.earlyApproval.scope === scope &&
        !!order.earlyApproval.actorId &&
        typeof order.earlyApproval.evidence === 'string' &&
        !!order.earlyApproval.evidence.trim() &&
        order.earlyApproval.actorId === (await getOperationsOwnerId(db)) &&
        order.earlyApproval.depositVersion === (await depositVersion(db, job))
      )
    )
      holds.push(
        order.earlyApproval
          ? 'The early exception is no longer valid. Wait for the deposit or request a fresh owner decision.'
          : 'The project deposit must clear before checkout.',
      );
  }
  if (
    !lines.length ||
    requests.length !== lines.length ||
    lines.some(
      (l) =>
        !requests.some(
          (r) =>
            r.id === l.requestId &&
            r.status === 'on_order' &&
            r.orderId === order.id &&
            r.projectId === order.projectId &&
            r.coreProjectId === order.coreProjectId &&
            r.projectItemId === l.projectItemId &&
            r.itemName === l.itemName &&
            r.partNumber === l.partNumber &&
            r.brand === l.brand &&
            r.quantity === l.quantity &&
            r.unitCostCents === l.unitCostCents &&
            (vendorDef(r.vendor)?.name ?? r.vendor) === order.vendor &&
            (r.source === 'shortage') === l.quoted,
        ),
    )
  )
    holds.push('Reconcile the order with its source requests and approved items.');
  // Manual, field and business requests need not have a Projects line. Re-read
  // the rules for every cart even when it was explicitly approved earlier.
  if (requests.some((r) => routeLine(r, rules).inventoryOnly)) holds.push(stockOnlyHold);
  if (requests.some((r) => r.purpose === 'test'))
    holds.push('Test purchases require the exact owner-approved order in Engineering.');
  if (requests.some((r) => r.purpose === 'substitution'))
    review.push('A substitution or price increase requires owner review.');
  if (requests.some((r) => r.unitCostCents == null || r.unitCostCents <= 0))
    holds.push('Confirm each price before release.');
  if (order.uncertainAt) holds.push('Confirm the vendor result before another checkout.');
  if (order.dateMovedAt) holds.push('Check delivery timing after the date change.');
  const timings = await orderWindow(db, job, requests, rules);
  if (job && order.courier !== timings.courier)
    holds.push('Check delivery timing and prepare a new order with the current shipping route.');
  if (timings.visitHold) holds.push('Reconfirm the affected room visit.');
  if (timings.cleared) holds.push('Confirm a new installation date before releasing this order.');
  if (timings.returnRisk) review.push('The return period could end before installation. Check delivery timing.');
  // Technician flags and manually corrected quantities keep their original
  // equipment link. Recheck the same sold scope and available units on each.
  const quoted = lines.filter((l) => l.quoted || l.projectItemId);
  const fingerprints: string[] = revision ? [revision] : [];
  if (quoted.length) {
    const items = quoted.flatMap((l) => (l.projectItemId ? [l.projectItemId] : []));
    if (!job || new Set(items).size !== quoted.length)
      holds.push('Match every quoted line to the current accepted materials.');
    if (job && items.length) {
      const materials = await loadMaterials(db, { itemIds: items }, lock);
      const wire = await wirePurchase(db, items);
      const { review: packageReview, visits } = await getContext(db, job.coreProjectId);
      const rooms = await roomRecords(db, items);
      const current = await jobLines(db, job.projectId);
      const pending = await pendingByLine(db, items);
      const stock = await matchedStock(
        db,
        quoted.flatMap((l) => [l.itemName, l.partNumber ?? '']),
        lock,
      );
      for (const l of quoted) {
        const m = materials.find((m) => m.itemId === l.projectItemId && m.projectId === job.projectId);
        const line = current.find((r) => r.id === l.projectItemId);
        if (
          !m ||
          !line ||
          m.item !== l.itemName ||
          m.model !== l.partNumber ||
          m.brand !== l.brand ||
          isClientSupplied(m.status, m.supplier) ||
          ['returned', 'installed'].includes(m.status) ||
          isAllowance(m.item, rules) ||
          /^returns?$/i.test(line.group ?? '')
        ) {
          holds.push('The equipment differs from the current job. Reconcile the source line.');
          continue;
        }
        const basis = materialBasis(m, packageReview);
        fingerprints.push(basis.fingerprint);
        const measurement = wire.get(m.itemId);
        if (measurement?.hold) holds.push(measurement.hold);
        if (measurement) fingerprints.push(...measurement.revisions);
        if (basis.hold) holds.push(basis.hold);
        if (job.fromProposal && !packageReview) holds.push('Review the accepted proposal link before buying.');
        const assigned = rooms.filter((r) => r.itemId === m.itemId);
        if (
          assigned.some(
            (r) =>
              r.projectId !== job.projectId || r.basis !== basis.fingerprint || (r.visitId && !roomVisit(r, visits)),
          )
        )
          holds.push('Reconfirm the current room allocations.');
        if (
          assigned.some((r) => r.lots.some((c) => c.state === 'damaged' && !r.lots.some((n) => n.replacesId === c.id)))
        )
          holds.push('Reconcile damaged units and replacements first.');
        const route = routeLine(line, rules);
        if (route.inventoryOnly) holds.push(stockOnlyHold);
        if (requiresModelReview({ ...l, isSundry: line.isSundry && l.isSundry }))
          review.push('Verify the exact equipment before approving. A project line has no model or part number.');
        if (route.vendor && norm(route.vendor) !== norm(order.vendor))
          review.push('A vendor differs from the planned source.');
        if (line.unitCostCents !== l.unitCostCents)
          holds.push('The expected unit price changed. Review and update the request.');
        const elsewhere = Math.max(
          0,
          (pending.get(m.itemId) ?? 0) - (UNPLACED_ORDER_STATUSES.some((s) => s === order.status) ? l.quantity : 0),
        );
        const coverage = purchaseNeed(line, assigned);
        const need = Math.max(0, coverage.needed - elsewhere);
        if (coverage.hold) holds.push(coverage.hold);
        else if (l.quantity > need) holds.push('This cart exceeds the remaining shortage.');
        if (need > 0 && hasStockConflict(m, stock)) holds.push(stockConflictHold);
        if (need > 0 && stock.some((s) => availableFor(s, m.itemId) > 0 && matchesStock(m, s)))
          holds.push('Mark Inventory in Projects to reserve matching stock before ordering the remaining units.');
      }
    }
  }
  // The PM issue rule is additional to the existing per-order rule. Two
  // separately named bot requests still share the lower vendor-cart limit.
  const botExtras = requests.filter(
    (r) => r.source !== 'shortage' && !['admin', 'project_manager'].includes(r.requestedByRole ?? ''),
  );
  const botTotal = purchaseTotal(botExtras);
  if (botExtras.length && botTotal != null && botTotal > settings.unquotedAutoLimitCents) {
    if (
      botExtras.every((r) => r.partNumber?.trim()) &&
      (order.approvedTotalCents ?? botTotal) < settings.namedItemNoticeLimitCents
    )
      notice = true;
    else
      review.push(
        'Items outside the accepted scope come to ' +
          dollars(botTotal) +
          ' (over ' +
          dollars(settings.unquotedAutoLimitCents) +
          ').',
      );
  }
  const issues = await relatedIssues(db, requests);
  for (const issue of issues.values()) {
    const needsManager = issue.rows.some((r) => !['admin', 'project_manager'].includes(r.requestedByRole ?? ''));
    const total = issue.total;
    // An otherwise visible vendor cart can share an issue with a corrected
    // equipment request. Keep that private price out of the other cart.
    const hidden = issue.rows.some((r) => r.projectItemId && !r.isSundry);
    const ownerReview = 'A related request includes equipment. Have the owner review the issue total.';
    if (total === null) review.push('Confirm all related costs across vendors.');
    else if (total > issueLimitCents)
      review.push(
        hidden
          ? ownerReview
          : 'Related unexpected costs across vendors total ' +
              dollars(total) +
              ', above the $500 project manager limit.',
      );
    if (!needsManager || total === null) continue;
    if (total <= settings.unquotedAutoLimitCents) continue;
    if (
      issue.rows.every((r) => !!r.partNumber?.trim()) &&
      total < settings.namedItemNoticeLimitCents &&
      (order.approvedTotalCents ?? total) < settings.namedItemNoticeLimitCents
    )
      notice = true;
    else
      review.push(
        hidden
          ? ownerReview
          : 'Items outside the accepted scope come to ' +
              dollars(total) +
              ' (over ' +
              dollars(settings.unquotedAutoLimitCents) +
              ').',
      );
  }
  if (requests.some((r) => r.projectItemId && r.source !== 'shortage'))
    review.push('Confirm this additional item separately from the quoted quantity.');
  const basis = identity + sha256(
    JSON.stringify([
      scope,
      order.projectId,
      order.coreProjectId,
      order.vendor,
      order.shipToKind,
      order.shipToAddress,
      order.approvedTotalCents,
      timings.installDate,
      timings.orderBy,
      timings.returnRisk,
      fingerprints.sort(),
      [...issues.values()].map((i) => requestScope(i.rows)).sort(),
    ]),
  );
  if (revision && order.status === 'failed' && order.reviewBasis !== basis)
    review.push('Review the product check before retrying this purchase.');
  return { holds: [...new Set(holds)], reviews: [...new Set(review)], basis, notice, timings, issues, hasProductCheck: !!revision };
}

export async function claimChecks(db: Db, order: PurchaseOrder, lines: PurchaseOrderLine[], lock = false) {
  const check = await procurementCheck(db, order, lines, lock);
  const holds = [...check.holds];
  if (order.approvedAuto) holds.push(...check.reviews);
  if (order.reviewBasis !== check.basis) holds.push('The approved scope, costs or timing changed. Recheck this order.');
  return { holds, check };
}
