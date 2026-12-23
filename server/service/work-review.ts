import type { Request } from 'express';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { serviceTickets, type ServiceWorkLog } from '@shared/schema';
import { runsService } from '@shared/service';
import type { ServiceClockEntry, TimeMatch } from '@shared/service-guide';
import { currentPrincipal } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { conflict, forbidden, notFound } from '../lib/http';

export type ServiceEntry = ServiceClockEntry & { workerId: string | null };
export const matchBody = z
  .object({
    logId: z.uuid(),
    entryId: z.string().min(1).max(100),
    sameWork: z.boolean(),
    minutes: z.number().int().positive(),
  })
  .strict();

/** Show candidates instead of assuming the same duration proves identity.
 * Never double-count an unresolved match, even in a preview. */
export async function reconcileTime(db: Db, ticketId: string, logs: ServiceWorkLog[], entries: ServiceEntry[]) {
  const saved = (
    await db.execute(sql`select m.log_id,m.entry_id,m.same_work,m.minutes
    from core.service_time_matches m join core.service_work_logs l on l.id=m.log_id where l.ticket_id=${ticketId}`)
  ).rows;
  const matches: TimeMatch[] = [];
  const held = new Set<string>();
  for (const entry of entries) {
    if (entry.allocation === 'held') {
      held.add(entry.id);
      continue;
    }
    for (const log of logs) {
      if (
        log.workedOn !== entry.date ||
        log.minutes !== entry.minutes ||
        (entry.workerId && log.userId && log.userId !== entry.workerId)
      )
        continue;
      const review = saved.find(
        (row) => row.log_id === log.id && row.entry_id === entry.id && row.minutes === entry.minutes,
      );
      const sameWork = review ? !!review.same_work : null;
      if (sameWork !== false) held.add(entry.id);
      matches.push({
        logId: log.id,
        entryId: entry.id,
        worker: entry.worker,
        date: entry.date,
        minutes: entry.minutes,
        sameWork,
      });
    }
  }
  const extra = entries.filter((entry) => !held.has(entry.id)).reduce((sum, e) => sum + e.minutes, 0);
  return { matches, extra };
}

export async function reviewTime(db: Db, req: Request, ticketId: string, body: z.infer<typeof matchBody>) {
  const p = currentPrincipal(req);
  if (!runsService(p) || p.via !== 'session') throw forbidden();
  return db.transaction(async (tx) => {
    const [ticket] = await tx.select().from(serviceTickets).where(eq(serviceTickets.id, ticketId)).for('update');
    if (!ticket) throw notFound('Ticket not found.');
    if (['pending_approval', 'approved', 'invoiced'].includes(ticket.billingStatus))
      throw conflict('Billing is locked. Check the existing approval.');
    // Serialize reviews of a Time Clock entry across tickets.
    if (ticket.jobId) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ticket.jobId}))`);
    const { timeclockMinutes, workLogs } = await import('./tickets');
    const entries = await timeclockMinutes(tx, ticket);
    const { matches } = await reconcileTime(tx, ticketId, await workLogs(tx, ticketId), entries.entries);
    const match = matches.find(
      (m) => m.logId === body.logId && m.entryId === body.entryId && m.minutes === body.minutes,
    );
    if (!match) throw conflict('These records no longer match. Check the ticket and time entry.');
    if (match.sameWork === body.sameWork) return { duplicate: true };
    if (body.sameWork && matches.some((m) => m.sameWork && (m.logId === body.logId || m.entryId === body.entryId)))
      throw conflict('This work is already paired with another entry.');
    await tx.execute(sql`insert into core.service_time_matches(log_id,entry_id,same_work,minutes,reviewed_by)
      values(${body.logId},${body.entryId},${body.sameWork},${body.minutes},${p.userId}) on conflict(log_id,entry_id)
      do update set same_work=excluded.same_work,reviewed_by=excluded.reviewed_by,minutes=excluded.minutes,reviewed_at=now()`);
    await audit(tx, req, {
      module: 'service',
      action: 'ticket.time_reviewed',
      entity: 'service_ticket',
      entityId: ticketId,
      after: body,
    });
    return { duplicate: false };
  });
}

export const assignBody = z
  .object({
    entryId: z.string().min(1).max(100),
    minutes: z.number().int().nonnegative(),
    date: z.iso.date(),
    action: z.enum(['assign', 'release']),
  })
  .strict();

/** Reserve an overlapping service-call entry for one ticket before work review.
 * The owner of the time entry and Time Clock itself are unchanged. */
export async function assignTime(db: Db, req: Request, ticketId: string, body: z.infer<typeof assignBody>) {
  const p = currentPrincipal(req);
  if (!runsService(p) || p.via !== 'session') throw forbidden();
  return db.transaction(async (tx) => {
    const [ticket] = await tx.select().from(serviceTickets).where(eq(serviceTickets.id, ticketId)).for('update');
    if (!ticket) throw notFound('Ticket not found.');
    if (!ticket.jobId || ['pending_approval', 'approved', 'invoiced'].includes(ticket.billingStatus))
      throw conflict('Check the linked job and the existing billing approval.');
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ticket.jobId}))`);
    const { timeclockMinutes } = await import('./tickets');
    const { entries } = await timeclockMinutes(tx, ticket);
    const entry = entries.find((e) => e.id === body.entryId && e.minutes === body.minutes && e.date === body.date);
    if (!entry || entry.allocation === 'automatic') throw conflict('This entry changed. Review the current time.');
    if (body.action === 'assign') {
      if (entry.allocation === 'assigned') return { duplicate: true };
      const result = await tx.execute(sql`insert into core.service_time_assignments(entry_id,ticket_id,assigned_by)
        values(${body.entryId},${ticketId},${p.userId}) on conflict do nothing`);
      if (!result.rowCount) throw conflict('This work belongs to a different ticket.');
    } else {
      if (entry.allocation !== 'assigned') return { duplicate: true };
      if (
        (await tx.execute(sql`select 1 from core.service_time_matches where entry_id=${body.entryId} and same_work`))
          .rowCount
      )
        throw conflict('Check the log match first. This time is still paired with work on the ticket.');
      await tx.execute(
        sql`delete from core.service_time_assignments where entry_id=${body.entryId} and ticket_id=${ticketId}`,
      );
    }
    await audit(tx, req, {
      module: 'service',
      action: 'ticket.time_' + body.action,
      entity: 'service_ticket',
      entityId: ticketId,
      after: body,
    });
    return { duplicate: false };
  });
}
