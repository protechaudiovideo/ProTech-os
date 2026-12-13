// GrokBot's return tools (Ben, Dec 13; docs/features/purchasing.md PUR-141..PUR-145, "For Remy"). Remy, GrokBot's
// "Orders & Returns" bot, takes requested returns, gets the return label on the vendor's site and reports it back.
// Same token scopes as the order tools: purchasing:read / purchasing:write on a person with Purchasing view / edit.
// The names are Ben's (returns_ready, return_claim, return_report_*), so they carry their own prefix.
import { z } from 'zod';
import { inArray } from 'drizzle-orm';
import { files, RETURN_METHODS, type PurchaseReturn } from '@shared/schema';
import { registerTool } from '../platform/mcp';
import { badRequest } from '../lib/http';
import type { Db } from '../db';
import { claimantOf } from './orders';
import {
  claimReturn, getReturnRow, LABEL_TYPES, METHOD_LABELS, readyReturns, REASON_LABELS, reportLabel, reportReturnFailed, reportReturnUpdate,
  RETURN_STATUS_LABELS, shipFromFor,
} from './returns';

const RULES = [
  'Claim a return with return_claim before you open the vendor site, so no other bot does it twice. The claim lasts about an hour.',
  'Get a return label (and RMA number when the vendor gives one) for the item and quantity given. Use the ship-from address given. If Ben named a method, use it when the vendor offers it; otherwise pick the easiest (a drop-off label is best).',
  'Report the label with return_report_label: the label file (labelBase64 + labelFilename + labelContentType, or labelUrl), the RMA number, the method, the return window end date, the carrier and tracking number if shown, and any instructions ("drop at any UPS store").',
  'If the vendor will not take it back, or you cannot get a label, call return_report_failed with the reason. The requester and Ben are told.',
  'Later news (refund pending, refund received) goes in return_report_update. Never pay, never buy anything, never cancel an order.',
];

async function returnForBot(db: Db, r: PurchaseReturn) {
  const photos = r.photoFileIds.length ? await db.select({ id: files.id, filename: files.filename, contentType: files.contentType }).from(files).where(inArray(files.id, r.photoFileIds)) : [];
  return {
    returnId: r.id, status: r.status, statusLabel: RETURN_STATUS_LABELS[r.status] ?? r.status,
    item: r.itemName, quantity: r.quantity, vendor: r.vendor, orderNumber: r.orderNumber, orderDate: r.orderDate, poName: r.poName, job: r.jobName,
    reason: r.reasonKind ? REASON_LABELS[r.reasonKind] : null, reasonDetail: r.reason, notes: r.notes,
    preferredMethod: r.preferredMethod ?? 'remy_decides', preferredMethodLabel: METHOD_LABELS[r.preferredMethod ?? 'remy_decides'] ?? r.preferredMethod,
    shipFrom: await shipFromFor(db, r),
    photos: photos.map((f) => ({ fileId: f.id, filename: f.filename, contentType: f.contentType, url: `/api/files/${f.id}` })),
    returnWindowEnds: r.windowEndsOn, rmaNumber: r.rmaNumber, trackingNumber: r.trackingNumber,
    claim: r.claimedByName && r.claimExpiresAt ? { by: r.claimedByName, until: r.claimExpiresAt } : null,
    requestedAt: r.requestedAt, requestedBy: r.createdByName,
    rules: RULES,
  };
}

const returnId = z.string().uuid();
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a yyyy-mm-dd date');

registerTool({
  name: 'returns_ready', prefix: 'returns', module: 'purchasing', access: 'read',
  description: 'Returns people requested in ProTech OS that wait for GrokBot to get a return label (plus any this token already claimed). Each has the item, quantity, vendor, vendor order number and date, PO name, ship-from address, reason, notes and photos, and Ben\'s preferred method ("remy_decides" = your choice). Claim one with return_claim before opening the vendor site.',
  input: {},
  async handler(_args, { db, principal }) {
    const rows = await readyReturns(db, claimantOf(principal));
    return { returns: await Promise.all(rows.map((r) => returnForBot(db, r))), rules: RULES };
  },
});

registerTool({
  name: 'return_get', prefix: 'return', module: 'purchasing', access: 'read',
  description: 'One return with its status, item, vendor, order number, RMA, tracking and claim.',
  input: { returnId },
  async handler(args, { db }) {
    return returnForBot(db, await getReturnRow(db, args.returnId));
  },
});

registerTool({
  name: 'return_claim', prefix: 'return', module: 'purchasing', access: 'write',
  description: 'Lock a requested return for this bot before working on the vendor site, so no other bot does it twice. The claim lasts about an hour (Purchasing settings). Fails if the return is not waiting for a label or another bot holds it.',
  input: { returnId },
  async handler(args, { db, principal }) {
    const r = await claimReturn(db, args.returnId, claimantOf(principal));
    return returnForBot(db, r);
  },
});

registerTool({
  name: 'return_report_label', prefix: 'return', module: 'purchasing', access: 'write',
  description: 'Report the return label for a claimed return. Send the label as labelBase64 + labelFilename + labelContentType (application/pdf, image/png or image/jpeg, under 3 MB), or as labelUrl (an https link ProTech OS downloads once and stores privately). Also: rmaNumber, method (ship_back | drop_off | vendor_pickup | rma_replacement), returnWindowEnds (yyyy-mm-dd), carrier and trackingNumber if shown, and instructions (e.g. "drop at any UPS store"). The requester and Ben are told the label is ready to print.',
  input: {
    returnId,
    labelBase64: z.string().max(4_500_000).optional(),
    labelFilename: z.string().trim().max(200).optional(),
    labelContentType: z.enum(LABEL_TYPES).optional(),
    labelUrl: z.string().url().max(2000).optional(),
    rmaNumber: z.string().trim().max(120).optional(),
    method: z.enum(RETURN_METHODS).optional(),
    returnWindowEnds: ymd.optional(),
    carrier: z.string().trim().max(40).optional(),
    trackingNumber: z.string().trim().min(8).max(40).optional(),
    instructions: z.string().trim().max(2000).optional(),
  },
  async handler(args, { db, principal }) {
    if (!args.labelBase64 && !args.labelUrl) throw badRequest('Send the label: labelBase64 (with labelFilename and labelContentType) or labelUrl.');
    const r = await reportLabel(db, args.returnId, claimantOf(principal), {
      rmaNumber: args.rmaNumber ?? null, method: args.method ?? null, windowEndsOn: args.returnWindowEnds ?? null, carrier: args.carrier ?? null,
      trackingNumber: args.trackingNumber ?? null, instructions: args.instructions ?? null,
      label: { base64: args.labelBase64 ?? null, url: args.labelBase64 ? null : args.labelUrl ?? null, filename: args.labelFilename ?? null, contentType: args.labelContentType ?? null },
    }, principal.userId);
    return { status: r.status, statusLabel: RETURN_STATUS_LABELS[r.status], labelStored: !!r.labelFileId, packageLinked: !!r.packageId, message: 'Recorded. The requester and Ben were told the label is ready to print.' };
  },
});

registerTool({
  name: 'return_report_failed', prefix: 'return', module: 'purchasing', access: 'write',
  description: 'Report that no return label could be had for a claimed return (the vendor refuses, the window closed, the site is down…). Releases the claim; the requester and Ben are told.',
  input: { returnId, reason: z.string().trim().min(3).max(2000) },
  async handler(args, { db, principal }) {
    const r = await reportReturnFailed(db, args.returnId, claimantOf(principal), args.reason);
    return { status: r.status, message: 'Recorded. The requester and Ben were told.' };
  },
});

registerTool({
  name: 'return_report_update', prefix: 'return', module: 'purchasing', access: 'write',
  description: 'Later news on a return after the label: status sent (shipped back; add trackingNumber and carrier if known), refund_pending, or refunded. refundAmount (dollars) is accepted only from a token on an admin account; refund amounts are shown to admins only.',
  input: {
    returnId,
    status: z.enum(['sent', 'refund_pending', 'refunded']),
    trackingNumber: z.string().trim().min(8).max(40).optional(),
    carrier: z.string().trim().max(40).optional(),
    refundAmount: z.number().min(0).max(1_000_000).optional(),
    note: z.string().trim().max(1000).optional(),
  },
  async handler(args, { db, principal }) {
    const r = await reportReturnUpdate(db, args.returnId, principal, claimantOf(principal), {
      status: args.status, trackingNumber: args.trackingNumber ?? null, carrier: args.carrier ?? null,
      refundCents: args.refundAmount != null ? Math.round(args.refundAmount * 100) : null, note: args.note ?? null,
    });
    return { status: r.status, statusLabel: RETURN_STATUS_LABELS[r.status], packageLinked: !!r.packageId };
  },
});
