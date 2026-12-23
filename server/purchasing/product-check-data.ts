import { and, desc, inArray, isNull } from 'drizzle-orm';
import { productChecks as checks, type ProductCheckRecord } from '@shared/schema/product-checks';
import type { ProductCheck } from '@shared/product-checks';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import type { JobContext } from './context';
import type { Material } from './fulfillment-data';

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

export async function latestProductChecks(db: Db, itemIds: string[]) {
  if (!itemIds.length) return new Map<string, ProductCheckRecord>();
  const rows = await db
    .selectDistinctOn([checks.itemId])
    .from(checks)
    .where(inArray(checks.itemId, itemIds))
    .orderBy(checks.itemId, desc(checks.sequence));
  return new Map(rows.map((r) => [r.itemId, r]));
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

export function checkFields(job: JobContext, m: Material, row?: ProductCheckRecord) {
  const scope = productScope(job, m);
  const checkVersion = sha256(JSON.stringify([scope, row?.id, row?.resolutionId]));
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
