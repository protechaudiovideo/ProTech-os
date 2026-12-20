// Staff parking review. Penny's payment-ready projection and actions stay manager-only.
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { files, parkingTicketImages, type ParkingTicket } from '@shared/schema';
import { PARKING_MODULE, PARKING_STATUSES, payAmountCents } from '@shared/parking-tickets';
import { audit } from '../core/audit';
import { registerTool } from '../platform/mcp';
import { canCapture, canManage, exportTicketRows, loadVisible, pickerJobs, settingsView, ticketRows, totalsOf } from './service';

const read = { module: PARKING_MODULE, prefix: 'parking', access: 'read', strictInput: true } as const;
const q = z.string().trim().min(1).max(100).optional();
const filters = { q, status: z.enum(['all', 'open', ...PARKING_STATUSES]).default('all'), mine: z.boolean().default(false) };
const page = { offset: z.number().int().min(0).max(100000).default(0), limit: z.number().int().min(1).max(100).default(25) };
function summary(t: ParkingTicket) {
  return { ticketId: t.id, status: t.status, readStatus: t.readStatus, citationNumber: t.citationNumber, plate: t.plate,
    plateState: t.plateState, vehicle: t.vehicle, issueDate: t.issueDate, dueDate: t.dueDate, createdAt: t.createdAt,
    ticketAmountCents: payAmountCents(t), paidAmountCents: t.status === 'paid' ? t.paidAmountCents : null };
}

registerTool({
  ...read, name: 'parking_tickets_list',
  description: 'Search tickets by citation, plate, vehicle, person or location. Only your own tickets unless you manage Parking Tickets. Managers can set mine or request totals for this page. Amounts in cents. This list does not authorize payment.',
  input: { ...filters, ...page, includeTotals: z.boolean().default(false) },
  async handler({ limit, offset, includeTotals, ...criteria }, { principal, db }) {
    const rows = await ticketRows(db, principal, criteria, offset, limit + 1);
    const batch = rows.slice(0, limit);
    return { tickets: batch.map(summary), nextOffset: rows.length > limit ? offset + limit : null,
      pageTotals: includeTotals && canManage(principal) ? totalsOf(batch) : null };
  },
});

registerTool({
  ...read, name: 'parking_ticket_inspect',
  description: 'Inspect a visible ticket, photo dimensions and receipt availability. No receipt contents, public links or storage keys. Open attachment paths only with the same authenticated ProTech OS connection.',
  input: { ticketId: z.string().uuid() },
  async handler({ ticketId }, { db, principal }) {
    const t = await loadVisible(db, principal, ticketId);
    const ownedFile = and(eq(files.module, PARKING_MODULE), eq(files.entity, 'parking_ticket'), eq(files.entityId, t.id));
    const photos = await db.select({ imageId: parkingTicketImages.id, width: parkingTicketImages.width,
      height: parkingTicketImages.height, contentType: files.contentType, bytes: files.size })
      .from(parkingTicketImages).innerJoin(files, eq(parkingTicketImages.fileId, files.id))
      .where(and(eq(parkingTicketImages.ticketId, t.id), ownedFile)).orderBy(asc(parkingTicketImages.position));
    const [receipt] = t.status === 'paid' && t.receiptFileId
      ? await db.select({ contentType: files.contentType, bytes: files.size }).from(files)
        .where(and(ownedFile, eq(files.id, t.receiptFileId))) : [];
    const base = '/api/parking-tickets/' + t.id;
    return { ...summary(t), issueTime: t.issueTime, agency: t.agency, location: t.location, violationCode: t.violationCode,
      violation: t.violationText, fineCents: t.fineCents, penaltyCents: t.penaltyCents, jobId: t.jobId,
      photos: photos.map(photo => ({ ...photo, path: base + '/images/' + photo.imageId + '/full' })),
      receipt: t.status === 'paid' ? { hasText: !!t.receiptText, hasExternalLink: !!t.receiptUrl,
        file: receipt ? { ...receipt, path: base + '/receipt' } : null } : null };
  },
});

registerTool({
  ...read, name: 'parking_tickets_export', permitted: canManage,
  description: 'Export a page of bookkeeping CSV, including its header. Requires Parking Tickets manage. Follow nextOffset for additional rows. Records the export count in the audit log.',
  input: { ...filters, ...page },
  async handler({ offset, limit, ...criteria }, { db, principal, req }) {
    const rows = await ticketRows(db, principal, criteria, offset, limit + 1);
    const batch = rows.slice(0, limit);
    const csv = await exportTicketRows(db, batch);
    await audit(db, req, { module: PARKING_MODULE, action: 'parking.exported', after: { count: batch.length, offset } });
    return { csv, count: batch.length, nextOffset: rows.length > limit ? offset + limit : null };
  },
});

registerTool({
  ...read, name: 'parking_settings_get', permitted: p => canCapture(p) || canManage(p),
  description: 'See parking vehicle choices and reader readiness. Auto-pay limit in cents is visible only to managers. Settings edits require a signed-in person.',
  input: {},
  async handler(_, { db, principal }) {
    const { vehicles, lastVehicle, claudeReady, autoPayLimitCents } = await settingsView(db, principal);
    return { vehicles, lastVehicle, claudeReady, ...(canManage(principal) ? { autoPayLimitCents } : {}) };
  },
});

registerTool({
  ...read, name: 'parking_jobs_list', permitted: canCapture,
  description: 'Find jobs for a parking ticket by job, customer or number. With no query, show nearby crew dates first. Requires capture rights and parkingtickets:write. Ticket photos use authenticated POST /api/parking-tickets/upload with the app’s framed body.',
  input: { q },
  async handler({ q }, { db, principal }) {
    return { jobs: await pickerJobs(db, principal, q) };
  },
});
