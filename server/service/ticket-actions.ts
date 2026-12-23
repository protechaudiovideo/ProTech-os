import type { Request } from 'express';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { serviceTickets, serviceWorkLogs } from '@shared/schema';
import { COVERAGE, runsService, TICKET_PRIORITIES, TICKET_STATUSES, WORK_KINDS, worksTickets } from '@shared/service';
import { currentPrincipal, hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { localDate } from '../lifecycle/store';
import { checkTicketContinuity } from './returns';
import { checkNotes } from './operations';
import { loadTicket } from './tickets';

const dateStr = z.iso.date();
export const optUrl = z.string().trim().max(1000).refine((v) => v === '' || /^https:\/\//i.test(v), 'Use an https:// link.').nullable().optional();
export const ticketPatch = z.object({
  title: z.string().trim().min(3).max(200).optional(),
  description: z.string().trim().max(5000).nullable().optional(),
  status: z.enum(TICKET_STATUSES).optional(),
  priority: z.enum(TICKET_PRIORITIES).optional(),
  coverage: z.enum(COVERAGE).optional(),
  customerId: z.string().uuid().nullable().optional(),
  siteId: z.string().uuid().nullable().optional(),
  jobId: z.string().uuid().nullable().optional(),
  assignedUserId: z.string().uuid().nullable().optional(),
  scheduledFor: dateStr.nullable().optional(),
  timeclockProjectId: z.string().trim().min(1).max(100).nullable().optional(),
  rmaUrl: optUrl,
  rmaNote: z.string().trim().max(1000).nullable().optional(),
  resolution: z.string().trim().max(5000).nullable().optional(),
});
export const workBody = z.object({
  kind: z.enum(WORK_KINDS).default('remote_fix'), minutes: z.number().int().min(1).max(24 * 60), free: z.boolean().default(false),
  note: z.string().trim().max(2000).optional(), workedOn: dateStr.optional(),
});

export async function activeAssignees(db: Db, p: Principal) {
  if (!worksTickets(p) || !hasScope(p, 'service', 'view')) throw forbidden();
  return (await db.execute(sql`select id, name from core.users where is_active order by name, id`)).rows as { id: string; name: string }[];
}

function editor(req: Request) {
  const p = currentPrincipal(req);
  if (!worksTickets(p) || !hasScope(p, 'service', 'edit')) throw forbidden('Service editing access required.');
  return p;
}

export async function updateTicket(db: Db, req: Request, id: string, body: z.infer<typeof ticketPatch>, expectedUpdatedAt?: string) {
  const p = editor(req);
  if (!Object.keys(body).length) throw badRequest('Specify at least one ticket field.');
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(serviceTickets).where(eq(serviceTickets.id, id)).for('update');
    if (!t) throw notFound('No such ticket.');
    if (expectedUpdatedAt && t.updatedAt.getTime() !== Date.parse(expectedUpdatedAt)) {
      throw conflict('This ticket changed. Read it again before editing.', 'stale_ticket');
    }
    if (body.assignedUserId && body.assignedUserId !== t.assignedUserId) {
      const users = await tx.execute(sql`select id from core.users where id = ${body.assignedUserId} and is_active for share`);
      if (!users.rows.length) throw badRequest('Choose an active user.');
    }
    checkNotes(...Object.values(body));
    await checkTicketContinuity(tx,t,body);
    const targetJob = body.jobId === undefined ? t.jobId : body.jobId;
    const targetClock = body.timeclockProjectId === undefined ? t.timeclockProjectId : body.timeclockProjectId;
    if (targetJob !== t.jobId || targetClock !== t.timeclockProjectId) {
      if (!runsService(p) || p.via !== 'session') throw forbidden('A service manager links the job and service time.');
      if (['pending_approval', 'approved', 'invoiced'].includes(t.billingStatus) ||
          (await tx.execute(sql`select 1 from core.service_time_assignments where ticket_id=${id}
            union all select 1 from core.service_time_matches m join core.service_work_logs l on m.log_id=l.id
            where l.ticket_id=${id} limit 1`)).rowCount) throw conflict('Time has been reviewed. Keep the original job and Time Clock project.');
      if (targetClock && !(await tx.execute(sql`select 1 from timeclock.projects tp join core.projects j on j.id=tp.core_project_id
        where tp.id=${targetClock} and j.id=${targetJob} and j.customer_id=${body.customerId === undefined ? t.customerId : body.customerId}`)).rowCount)
        throw badRequest('Select a Time Clock project linked to this exact client and job.');
    }
    if(body.customerId!==undefined||body.siteId!==undefined||body.jobId!==undefined){
      const site=body.siteId===undefined?t.siteId:body.siteId, customer=body.customerId===undefined?t.customerId:body.customerId, job=body.jobId===undefined?t.jobId:body.jobId;
      if(site&&!(await tx.execute(sql`select id from core.service_sites where id=${site} and customer_id=${customer} and archived_at is null`)).rowCount || job&&!(await tx.execute(sql`select id from core.projects where id=${job} and customer_id=${customer} and (${site}::uuid is null or property_id is null or property_id=(select property_id from core.service_sites where id=${site}))`)).rowCount)throw badRequest('Check client, project and site.');
      if(site!==t.siteId||customer!==t.customerId||job!==t.jobId){
        if(!runsService(p)||p.via!=='session')throw forbidden();
        body.coverage='review';
        await tx.execute(sql`update core.service_commitments set contract_id=null,basis='review',respond_by=null where ticket_id=${id}`);
      }
    }
    if (body.coverage !== undefined) {
      if (!runsService(p) || p.via !== "session") throw forbidden('Only a project manager or an admin can change whether a ticket is covered or billable.');
      if (['pending_approval', 'approved', 'invoiced'].includes(t.billingStatus)) throw conflict('Billing is already prepared for this ticket.', 'billing_locked');
    }
    if(body.coverage)await tx.execute(sql`insert into core.service_commitments(ticket_id,basis) values(${id},${body.coverage}) on conflict(ticket_id) do update set basis=excluded.basis`);
    const patch: Partial<typeof serviceTickets.$inferInsert> = { ...body, rmaUrl: body.rmaUrl === '' ? null : body.rmaUrl, updatedAt: new Date(Math.max(Date.now(), t.updatedAt.getTime() + 1)) };
    if (body.status && body.status !== t.status) {
      if (['resolved', 'closed'].includes(body.status) && !t.resolvedAt) patch.resolvedAt = new Date();
      if (body.status === 'closed') patch.closedAt = new Date();
      if (!['resolved', 'closed'].includes(body.status)) { patch.resolvedAt = null; patch.closedAt = null; }
    }
    const [row] = await tx.update(serviceTickets).set(patch).where(eq(serviceTickets.id, t.id)).returning();
    await audit(tx, req, { module: 'service', action: 'ticket.updated', entity: 'service_ticket', entityId: t.id, before: Object.fromEntries(Object.keys(body).map((k) => [k, (t as Record<string, unknown>)[k]])), after: body });
    return row!;
  });
}

// The existing UUID primary key enforces single insertion even under simultaneous retries.
// A reused key only succeeds for the same ticket, actor and work details.
export async function logTicketWork(db: Db, req: Request, id: string, body: z.infer<typeof workBody>, requestId?: string) {
  const p = editor(req);
  return db.transaction(async (tx) => {
    const t = await loadTicket(tx, id);
    checkNotes(body.note);
    const values = { ticketId: t.id, userId: p.userId, userName: p.name, kind: body.kind, minutes: body.minutes,
      free: body.free, note: body.note ?? null, workedOn: body.workedOn ?? localDate() };
    const [row] = await tx.insert(serviceWorkLogs).values({ ...values, id: requestId })
      .onConflictDoNothing({ target: serviceWorkLogs.id }).returning();
    if (!row) {
      const [prior] = await tx.select().from(serviceWorkLogs).where(eq(serviceWorkLogs.id, requestId!));
      if (!prior || prior.ticketId !== t.id || prior.userId !== p.userId || prior.kind !== body.kind ||
          prior.minutes !== body.minutes || prior.free !== body.free || prior.note !== values.note || prior.workedOn !== values.workedOn) {
        throw conflict('This work log ID is already in use.', 'work_log_conflict');
      }
      return { ticketId: id, logId: prior.id, alreadyLogged: true };
    }
    await audit(tx, req, { module: 'service', action: 'ticket.work_logged', entity: 'service_ticket', entityId: t.id,
      after: { logId: row.id, minutes: row.minutes, kind: row.kind, free: row.free } });
    return { ticketId: id, logId: row.id, alreadyLogged: false };
  });
}
