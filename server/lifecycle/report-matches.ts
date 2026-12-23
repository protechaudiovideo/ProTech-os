// Field staff may acknowledge a specific open need on their job. Never
// disclose the requester, notes, vendor, pricing or other Purchasing data.
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { changeOrderItems as items, changeOrders, purchaseRequests as requests, type PurchaseRequest } from '@shared/schema';
import { projects as lists } from '@shared/schema/projects';
import { type OpenReportItem, reportItemName } from '@shared/daily-reports';
import { fieldPrivate } from '@shared/field-visits';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { conflict } from '../lib/http';
import { markHandedOff, storedPurchasingHooks, type PurchaseRequestInput, type PurchaseRequestResult } from './purchasing-hooks';
import type { Candidate } from './report-plan';

const parts = (db: Db, jobId: string, id?: string) => db.select({ part: requests }).from(requests)
  .innerJoin(lists, eq(lists.id, requests.projectId))
  .where(and(eq(requests.coreProjectId, jobId), eq(lists.coreProjectId, jobId), eq(lists.status, 'Active'),
    isNull(requests.projectItemId), isNull(requests.orderId), inArray(requests.status, ['open','flagged']),
    id ? eq(requests.id, id) : undefined));
const scopes = (db: Db, jobId: string, id?: string) => db.select({ line: items }).from(items)
  .innerJoin(changeOrders, eq(changeOrders.id, items.changeOrderId))
  .where(and(eq(items.jobId, jobId), eq(changeOrders.jobId, jobId), eq(changeOrders.status, 'draft'),
    eq(items.kind, 'scope'), isNull(items.removedAt), isNull(changeOrders.field), id ? eq(items.id, id) : undefined));

function partInfo(row: PurchaseRequest): OpenReportItem {
  return {
    kind:'part', id:row.id, createdAt:row.createdAt.toISOString(), description:row.itemName, quantity:row.quantity,
    version:sha256(JSON.stringify([row.id,row.updatedAt,row.projectId,row.itemName,row.quantity,row.source,row.status])),
    canLink: ((row.source === 'manual' && row.status === 'open') || (row.source === 'technician' && row.status === 'flagged'))
      && row.unitCostCents == null && row.ancillaryCents === 0 && !row.issueRef
      && (row.purpose === 'standard' || row.purpose === 'unexpected'),
  };
}
function scopeInfo(row: typeof items.$inferSelect): OpenReportItem {
  return {
    kind:'scope', id:row.id, createdAt:row.createdAt.toISOString(), description:row.description, quantity:row.quantity,
    version:sha256(JSON.stringify([row.id,row.changeOrderId,row.description,row.quantity,row.createdAt])),
    canLink:row.quantity === 1 && row.source !== 'daily_report' && row.unitPriceCents == null,
  };
}

export async function openReportItems(db: Db, jobId: string) {
  const available = (await parts(db,jobId)).map(({part}) => partInfo(part));
  available.push(...(await scopes(db,jobId)).map(({line}) => scopeInfo(line)));
  return available.filter(i => !fieldPrivate.test(i.description)).sort((a,b) => a.createdAt.localeCompare(b.createdAt));
}

export function verifyMatch(line: Pick<Candidate,'description'|'quantity'|'kind'|'match'>, match?: OpenReportItem) {
  if (!match?.canLink || match.kind !== line.kind || match.id !== line.match?.id || match.version !== line.match.version
    || match.quantity !== line.quantity || reportItemName(match.description) !== reportItemName(line.description))
    throw conflict('The existing item changed or needs office review. Review the current quantity and request again.', 'report_match_changed');
}

export async function linkPart(tx: Db, jobId: string, line: Candidate, input: PurchaseRequestInput): Promise<PurchaseRequestResult> {
  const [row] = await parts(tx,jobId,line.match!.id).for('update');
  verifyMatch(line, row && partInfo(row.part));
  const part = row!.part;
  const link = await storedPurchasingHooks.createPurchaseRequest(tx, {
    ...input, source:'daily_report_match', requestedBy:{...input.requestedBy, fieldOnly:part.status==='flagged'},
  });
  await markHandedOff(tx, link.id, part.id);
  // Only attach the identity. Preparation, pricing, source and requester stay as recorded.
  await tx.update(requests).set({ issueRef:line.id, updatedAt:new Date() }).where(eq(requests.id,part.id));
  return { id:part.id, status:link.status, system:'purchasing', deduped:true };
}

export async function linkScope(tx: Db, jobId: string, line: Candidate) {
  const [row] = await scopes(tx,jobId,line.match!.id).for('update');
  verifyMatch(line,row && scopeInfo(row.line));
  return row!.line.id;
}
