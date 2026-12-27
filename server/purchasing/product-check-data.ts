import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { purchaseOrderEvents } from '@shared/schema/purchasing';
import { productChecks as checks, type ProductCheckRecord } from '@shared/schema/product-checks';
import type { ProductCheck } from '@shared/product-checks';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import type { JobContext } from './context';
import type { Material, Room } from './fulfillment-data';

export const modelKey = (value?: string | null) => (value ?? '').replace(/\s/g, '').toLowerCase();
export type ModelDifference = { lineId: string; expected: string; observed: string; quantity: number };
export type ReportLink = { checkId: string; lineId: string; quantity: number; ownerReview: boolean };
type CheckState = ProductCheckRecord & { reports?: ReportLink[] };

// Each flag is attached to the materials line, not a name, supplier or guessed
// PO link. If a list is reassigned the hold remains but the prior evidence
// never follows it to another customer.
export async function openProductChecks(db: Db, itemIds?: string[]) {
  if (itemIds && !itemIds.length) return new Map<string, string>();
  const rows = await db
    .select({ item: checks.itemId, due: checks.dueOn })
    .from(checks)
    .where(and(isNull(checks.resolvedAt), itemIds ? inArray(checks.itemId, itemIds) : undefined));
  return new Map(rows.map((r) => [r.item, r.due]));
}

export async function latestProductChecks(db: Db, itemIds: string[], withReports = false) {
  if (!itemIds.length) return new Map<string, CheckState>();
  const rows = await db
    .selectDistinctOn([checks.itemId])
    .from(checks)
    .where(inArray(checks.itemId, itemIds))
    .orderBy(checks.itemId, desc(checks.sequence));
  const latest = new Map<string, CheckState>(rows.map((r) => [r.itemId, r]));
  const open = rows.filter(r => !r.resolvedAt);
  if (withReports && open.length) {
    const byCheck = new Map(open.map(r => [r.id, latest.get(r.itemId)!]));
    const linked = await db.select({ data: purchaseOrderEvents.data }).from(purchaseOrderEvents)
      .where(and(eq(purchaseOrderEvents.kind, 'product_check'),
        inArray(sql<string>`${purchaseOrderEvents.data}->>'checkId'`, [...byCheck.keys()])))
      .orderBy(purchaseOrderEvents.id);
    for (const { data } of linked) {
      const link = data as ReportLink;
      (byCheck.get(link.checkId)!.reports ??= []).push(link);
    }
  }
  return latest;
}

export function productScope(job: JobContext, m: Material) {
  return sha256(
    JSON.stringify([
      m.projectId,
      m.itemId,
      job.coreProjectId,
      job.customer?.id ?? null,
      job.clientName,
      job.propertyId,
      job.siteAddress,
      job.customerConflict,
      m.room,
      m.system,
      m.brand,
      m.item,
      m.model,
      m.quantity,
      m.supplier,
    ]),
  );
}

export function checkFields(job: JobContext, m: Material, row?: CheckState, rooms: Room[] = []) {
  const scope = productScope(job, m);
  // A verification must refer to the cartons the person actually reviewed.
  const lots = rooms.flatMap(r => r.lots.map(l => [l.id, l.revision]));
  const checkVersion = sha256(JSON.stringify([scope, row?.id, row?.resolutionId,
    ...(lots.length ? [lots] : []), ...(row?.reports ?? [])]));
  const scopeChanged = !!row && row.scope !== scope;
  const productCheck: ProductCheck | null =
    !row || (row.resolution && scopeChanged)
      ? null
      : {
          id: row.id,
          kind: row.kind,
          dueOn: row.dueOn,
          openedAt: row.createdAt.toISOString(),
          expected: scopeChanged ? null : row.expected,
          observed: scopeChanged ? null : row.observed,
          proof: scopeChanged ? null : row.proof,
          scopeChanged,
          resolution: row.resolution,
          confirmed: row.confirmed,
          evidence: row.evidence,
          resolvedAt: row.resolvedAt?.toISOString() ?? null,
        };
  return { checkVersion, productCheck };
}
