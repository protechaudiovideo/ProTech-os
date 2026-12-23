import type { Request, RequestHandler } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { vendorNameIssue } from '@shared/purchasing-vendor';
import { purchaseRequests } from '@shared/schema';
import { currentPrincipal } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, notFound, parseBody } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { getBusinessRules } from '../rules/store';
import { loadJob } from './context';
import { requesterRole } from './orders';
import { selectionHold } from './queue-reads';
import { requestVersion, vendorDef } from './vendors';
import { requestView } from './views';

const vendorChange = {
  expectedRequestVersion: z.string().regex(/^[a-f0-9]{64}$/),
  expectedVendor: z.string().max(120).nullable(),
  vendor: z.string().max(120).nullable(),
};
const requestId = z.string().uuid();
// The staff API already permits a quantity or note alongside a vendor edit.
// Assistants can change only the reviewed supplier, never the price or amount.
const staffEdit = z.strictObject({
  ...vendorChange,
  quantity: z.number().int().min(1).max(10_000).optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});

function chosenVendor(raw: string | null) {
  if (raw === null) return null;
  const issue = vendorNameIssue(raw);
  if (issue) throw badRequest(issue);
  const name = raw.trim().replace(/\s+/g, ' ');
  const known = vendorDef(name);
  if (!known) return name;
  // The routing matcher accepts free-form descriptions. Never silently
  // replace a custom seller with a familiar name embedded inside it.
  if (![known.name, ...known.aliases].some((a) => a.toLowerCase() === name.toLowerCase()))
    throw badRequest('A listed vendor has a similar name. Verify the seller before choosing it.');
  return known.name;
}

async function editVendor(db: Db, req: Request, id: string, edit: z.infer<typeof staffEdit>) {
  const p = currentPrincipal(req);
  const vendor = chosenVendor(edit.vendor);
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(purchaseRequests).where(eq(purchaseRequests.id, id)).for('update');
    if (!row) throw notFound('That purchase request no longer exists.');
    if (row.orderId || (row.status !== 'open' && row.status !== 'flagged'))
      throw conflict('This request is no longer open for vendor changes.');
    const changeQuantity = edit.quantity !== undefined && edit.quantity !== row.quantity;
    const changeNote = edit.note !== undefined && edit.note !== row.note;
    if (row.vendor === vendor && !changeQuantity && !changeNote) return { row, changed: false };
    if (row.vendor !== edit.expectedVendor || requestVersion(row) !== edit.expectedRequestVersion)
      throw conflict('The request changed. Refresh To Order and review it before changing the vendor.');
    const [updated] = await tx
      .update(purchaseRequests)
      .set({
        vendor,
        ...(changeNote ? { note: edit.note } : {}),
        ...(changeQuantity
          ? {
              quantity: edit.quantity,
              source: row.source === 'shortage' ? ('manual' as const) : row.source,
              requestedByName: p.name,
              requestedByRole: await requesterRole(tx, p),
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(purchaseRequests.id, id))
      .returning();
    if (!updated) throw conflict('The request changed. Refresh To Order.');
    await audit(tx, req, {
      module: 'purchasing',
      action: 'request.updated',
      entity: 'purchase_request',
      entityId: row.id,
      before: { vendor: row.vendor, quantity: row.quantity },
      after: { vendor: updated.vendor, quantity: updated.quantity },
    });
    return { row: updated, changed: true };
  });
}

export function editRequestVendor(db: Db): RequestHandler {
  return async (req, res, next) => {
    if (!req.body || typeof req.body !== 'object' || !Object.hasOwn(req.body, 'vendor')) return next();
    const { row } = await editVendor(db, req, requestId.parse(req.params.id), parseBody(staffEdit, req));
    res.json(requestView(currentPrincipal(req), row));
  };
}

registerTool({
  name: 'purchasing_request_vendor',
  module: 'purchasing',
  access: 'write',
  strictInput: true,
  description:
    'Set or clear the verified vendor on one existing open or flagged purchase request. Use its current id, vendor (including null) and requestVersion from purchasing_queue. Only use the exact verified seller name. Never include URLs, payment or login details. Refresh on conflict. A repeat of the same selection is unchanged. Respect any purchaseHold on the saved request, including a check on the approved model, finish or fit. This does not create a request, approve or place an order, change amounts or override any hold.',
  input: { requestId, ...vendorChange },
  handler: async ({ requestId, ...edit }, { db, req }) => {
    const { row, changed } = await editVendor(db, req, requestId, edit);
    const rules = await getBusinessRules(db);
    const job = row.projectId ? await loadJob(db, row.projectId) : null;
    const purchaseHold = await selectionHold(db, job, [row], rules);
    return {
      id: row.id,
      status: row.status,
      vendor: row.vendor,
      requestVersion: requestVersion(row),
      changed,
      ...(purchaseHold ? { purchaseHold } : {}),
    };
  },
});
