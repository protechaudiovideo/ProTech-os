// Service tickets (plan 5.8; SVC-001..SVC-016). From calls, texts, email and the AI voice line (bots through the
// `service_ticket_create` MCP tool, deduplicated by the call or message id), or typed in. Each ticket shows the
// client's plan and whether the work is covered or billable; Ben's free remote fixes are logged so the free work
// can be counted; time comes from Timeclock (service-call entries on the ticket's job) plus time logged on the
// ticket; billing is hours × rate → Ben's approval → the invoice number (D-Tools / QuickBooks stay the author).
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { moneySettings, serviceTickets, serviceWorkLogs, type ServiceTicket } from '@shared/schema';
import {
  billableMinutes, defaultCoverage, OPEN_STATUSES, serviceAmountCents, type Coverage, type TicketStatus,
} from '@shared/service';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../lib/http';
import { getBusinessRules } from '../rules/store';
import { addTimeline } from '../crm/timeline';
import { localDate } from '../lifecycle/store';
import { alertTeam, checkNotes, responseDue, safetyPattern, supportAt } from './operations';
import { activePlan } from './plans';

type Row = Record<string, unknown>;
const s = (v: unknown) => (v == null || v === '' ? null : String(v));

export async function loadTicket(db: Db, id: string): Promise<ServiceTicket> {
  const [t] = await db.select().from(serviceTickets).where(eq(serviceTickets.id, id));
  if (!t) throw notFound('No such ticket.');
  return t;
}

export interface NewTicket {
  customerId?: string | null; siteId?: string | null; jobId?: string | null; title: string; description?: string; channel: string; priority: string;
  contactName?: string; contactPhone?: string; contactEmail?: string; sourceRef?: string | null;
  /** Keep original inbox content on the ticket, outside the general CRM timeline. */
  privateDescription?: boolean;
  by: { userId: string | null; name: string; via: 'person' | 'bot' };
}

/** Finds the customer by phone (last 10 digits) or email when a bot does not know the id. */
export async function matchCustomer(db: Db, phone?: string | null, email?: string | null): Promise<string | null> {
  const digits = (phone ?? '').replace(/\D/g, '').slice(-10);
  if (digits.length === 10) {
    const matches = (await db.execute(sql`select id from core.customers where merged_into_id is null and removed_at is null and (right(regexp_replace(coalesce(mobile, ''), '\\D', '', 'g'), 10) = ${digits}
      or right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10) = ${digits}) order by created_at limit 2`)).rows as Row[];
    if(matches.length>1)return null;
    if(matches.length) return String(matches[0].id);
  }
  if (email?.includes('@')) {
    const matches = (await db.execute(sql`select id from core.customers where merged_into_id is null and removed_at is null and (lower(email) = ${email.toLowerCase()} or lower(secondary_email) = ${email.toLowerCase()}) limit 2`)).rows as Row[];
    if(matches.length>1)return null;
    if(matches.length) return String(matches[0].id);
  }
  return null;
}

export async function createTicket(db: Db, t: NewTicket): Promise<{ ticket: ServiceTicket; deduped: boolean }> {
  if (t.sourceRef) {
    const [dup] = await db.select().from(serviceTickets).where(eq(serviceTickets.sourceRef, t.sourceRef));
    if (dup) return { ticket: dup, deduped: true };
  }
  let customerId = t.customerId ?? null;
  if (!customerId && t.siteId) customerId = s(((await db.execute(sql`select customer_id from core.service_sites where id = ${t.siteId}`)).rows[0] as Row | undefined)?.customer_id);
  if (!customerId && t.jobId) customerId = s(((await db.execute(sql`select customer_id from core.projects where id = ${t.jobId}`)).rows[0] as Row | undefined)?.customer_id);
  if (!customerId) customerId = await matchCustomer(db, t.contactPhone, t.contactEmail);
  let siteId = t.siteId ?? null;
  if (!siteId && customerId) {
    const sites = (await db.execute(sql`select id from core.service_sites where customer_id = ${customerId} and archived_at is null`)).rows as Row[];
    if(sites.length===1 && !(await db.execute(sql`select 1 from core.properties p where customer_id=${customerId} and not is_billing
      and p.id is distinct from (select property_id from core.service_sites where id=${sites[0].id})`)).rowCount)siteId=String(sites[0].id);
  }
  checkNotes(t.title,t.description);
  if(siteId && !(await db.execute(sql`select id from core.service_sites where id=${siteId} and customer_id=${customerId} and archived_at is null`)).rowCount)throw badRequest('Client and site do not match.');
  if(t.jobId && !(await db.execute(sql`select id from core.projects where id=${t.jobId} and customer_id=${customerId} and (${siteId}::uuid is null or property_id is null or property_id=(select property_id from core.service_sites where id=${siteId}))`)).rowCount) throw badRequest('Project belongs to a different client.');
  const plan = await activePlan(db, customerId,siteId);
  const contract=await supportAt(db,siteId);
  const safety=t.channel==='monitoring'||safetyPattern.test(t.title+' '+(t.description??''));
  const deadline=safety?new Date():responseDue(new Date(),contract?.terms??{});
  const covered=!!siteId && !!plan && plan.startDate<=localDate() && plan.renewalDate>localDate() && !safety;
  const [row] = await db.insert(serviceTickets).values({
    customerId, siteId, jobId: t.jobId ?? null, title: t.title, description: t.description ?? null, channel: t.channel, priority: safety?'urgent':t.priority,
    coverage: defaultCoverage(covered), contactName: t.contactName ?? null, contactPhone: t.contactPhone ?? null, contactEmail: t.contactEmail ?? null,
    sourceRef: t.sourceRef ?? null, createdVia: t.by.via, createdById: t.by.userId, createdByName: t.by.name,
  }).onConflictDoNothing().returning();
  if (!row) {
    const [dup] = await db.select().from(serviceTickets).where(eq(serviceTickets.sourceRef, t.sourceRef!));
    return { ticket: dup!, deduped: true };
  }
  await db.execute(sql`insert into core.service_commitments(ticket_id,contract_id,next_action,respond_by,safety,basis)
    values(${row.id},${contract?.id??null},${safety?'Escalate to the designated human and provider immediately':!siteId?'Confirm the property':!deadline?'Verify hours and response target':'Respond to the client'},${deadline},${safety},${covered?'remote':'review'})`);
  if(safety)await alertTeam(db,row.id);
  if (customerId) {
    await addTimeline(db, { customerId, projectId: t.jobId ?? null, kind: 'note', module: 'service', sourceRef: `ticket:${row.id}`, title: `Service ticket ${row.number}: ${row.title}`, body: t.privateDescription ? null : t.description ?? null, actorUserId: t.by.userId });
  }
  return { ticket: row, deduped: false };
}

/** Timeclock service-call minutes for the ticket: its Timeclock project, or projects linked to its job, while it is open. */
export async function timeclockMinutes(db: Db, t: ServiceTicket): Promise<{ minutes: number; entries: Array<{ worker: string; date: string; minutes: number }> }> {
  if (!t.timeclockProjectId && !t.jobId) return { minutes: 0, entries: [] };
  const projectWhere = t.timeclockProjectId ? sql`te.project_id = ${t.timeclockProjectId}` : sql`te.project_id in (select id from timeclock.projects where core_project_id = ${t.jobId})`;
  const until = t.closedAt ?? t.resolvedAt ?? new Date();
  const rows = (await db.execute(sql`select coalesce(nullif(u.display_name, ''), u.first_name || ' ' || u.last_name, 'Unknown') as worker, te.clock_in_time,
      greatest(0, extract(epoch from (te.clock_out_time - te.clock_in_time)) / 60.0 - coalesce(te.break_minutes, 0)) as minutes
    from timeclock.time_entries te left join timeclock.users u on u.id = te.user_id
    where ${projectWhere} and te.location_type = 'service-call' and te.clock_out_time is not null
      and te.clock_in_time >= ${new Date(t.createdAt.getTime() - 12 * 3600_000)} and te.clock_in_time <= ${until}
    order by te.clock_in_time`)).rows as Row[];
  const entries = rows.map((r) => ({ worker: String(r.worker), date: localDate(new Date(String(r.clock_in_time))), minutes: Math.round(Number(r.minutes)) }));
  return { minutes: entries.reduce((a, e) => a + e.minutes, 0), entries };
}

export async function serviceRateCents(db: Db): Promise<number> {
  const [row] = await db.select().from(moneySettings).where(eq(moneySettings.key, 'service'));
  const v = (row?.value as { hourlyRateCents?: number } | undefined)?.hourlyRateCents;
  if (typeof v === 'number' && v > 0) return v;
  const rules = await getBusinessRules(db).catch(() => DEFAULT_BUSINESS_RULES);
  return rules.laborRates.changeOrderPerTechCents;
}

export async function setServiceRate(db: Db, hourlyRateCents: number, userId: string) {
  const value = { hourlyRateCents };
  await db.insert(moneySettings).values({ key: 'service', value, updatedById: userId }).onConflictDoUpdate({ target: moneySettings.key, set: { value, updatedById: userId, updatedAt: new Date() } });
}

export async function workLogs(db: Db, ticketId: string) {
  return db.select().from(serviceWorkLogs).where(eq(serviceWorkLogs.ticketId, ticketId)).orderBy(desc(serviceWorkLogs.workedOn), desc(serviceWorkLogs.createdAt));
}

/** The ticket page's data. Billing amounts only when `finances` (seesFinances). */
export async function ticketView(db: Db, t: ServiceTicket, finances: boolean) {
  const [logs, tc, plan,agreement] = await Promise.all([workLogs(db, t.id), timeclockMinutes(db, t), activePlan(db, t.customerId,t.siteId),supportAt(db,t.siteId,localDate(t.createdAt))]);
  const names = (await db.execute(sql`select
      (select display_name from core.customers where id = ${t.customerId}::uuid) as customer_name,
      (select name from core.service_sites where id = ${t.siteId}::uuid) as site_name,
      (select ovrc_url from core.service_sites where id = ${t.siteId}::uuid) as ovrc_url,
      (select name from core.projects where id = ${t.jobId}::uuid) as job_name,
      (select name from core.users where id = ${t.assignedUserId}::uuid) as assigned_name`)).rows[0] as Row;
  const billable = billableMinutes(t.coverage as Coverage, logs, tc.minutes);
  const freeMinutes = logs.filter((l) => l.free).reduce((a, l) => a + l.minutes, 0);
  const { billingAmountCents, billingRateCents, ...rest } = t;
  return {
    ...rest,
    ...(finances ? { billingAmountCents, billingRateCents } : {}),
    customerName: s(names.customer_name), siteName: s(names.site_name), ovrcUrl: s(names.ovrc_url), jobName: s(names.job_name), assignedName: s(names.assigned_name),
    agreement:agreement?{id:String(agreement.id),tier:String(agreement.tier),through:String(agreement.ends)}:null,
    plan: plan ? { id: plan.id, tier: plan.tier, billingPeriod: plan.billingPeriod, renewalDate: plan.renewalDate } : null,
    logs: logs.map((l) => ({ id: l.id, userName: l.userName, kind: l.kind, minutes: l.minutes, free: l.free, note: l.note, workedOn: l.workedOn })),
    timeclock: tc,
    minutes: { logged: logs.reduce((a, l) => a + l.minutes, 0), free: freeMinutes, timeclock: tc.minutes, billable },
  };
}

export async function listTickets(db: Db, f: { status?: 'open' | 'closed' | 'all' | TicketStatus; customerId?: string; siteId?: string; q?: string }) {
  const where = [sql`true`];
  if (!f.status || f.status === 'open') where.push(sql`t.status in ('new', 'scheduled', 'in_progress', 'waiting')`);
  else if (f.status === 'closed') where.push(sql`t.status in ('resolved', 'closed')`);
  else if (f.status !== 'all') where.push(sql`t.status = ${f.status}`);
  if (f.customerId) where.push(sql`t.customer_id = ${f.customerId}`);
  if (f.siteId) where.push(sql`t.site_id = ${f.siteId}`);
  if (f.q) where.push(sql`(lower(t.title) like ${`%${f.q.toLowerCase()}%`} or lower(coalesce(c.display_name, '')) like ${`%${f.q.toLowerCase()}%`} or t.number::text = ${f.q.replace(/\D/g, '') || '-1'})`);
  const rows = (await db.execute(sql`select t.id, t.number, t.title, t.status, t.priority, t.channel, t.coverage, t.scheduled_for, t.created_at, t.created_via, t.billing_status,
      c.display_name as customer_name, s.name as site_name, u.name as assigned_name,
      coalesce((select c.tier from core.service_commitments m join core.service_contracts c on m.contract_id=c.id where m.ticket_id=t.id and c.family='support'),(select tier from core.service_plans sp where sp.site_id = t.site_id and sp.status = 'active' limit 1)) as plan_tier
    from core.service_tickets t left join core.customers c on c.id = t.customer_id left join core.service_sites s on s.id = t.site_id left join core.users u on u.id = t.assigned_user_id
    where ${sql.join(where, sql` and `)}
    order by case t.priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end, t.created_at desc limit 300`)).rows as Row[];
  return rows.map((r) => ({
    id: String(r.id), number: Number(r.number), title: String(r.title), status: String(r.status), priority: String(r.priority), channel: String(r.channel), coverage: String(r.coverage),
    scheduledFor: s(r.scheduled_for), createdAt: new Date(String(r.created_at)).toISOString(), createdVia: String(r.created_via), billingStatus: String(r.billing_status),
    customerName: s(r.customer_name), siteName: s(r.site_name), assignedName: s(r.assigned_name), planTier: s(r.plan_tier),
  }));
}

/** Open tickets (Today card). */
export async function openTickets(db: Db) {
  return db.select({ id: serviceTickets.id, number: serviceTickets.number, title: serviceTickets.title, priority: serviceTickets.priority, status: serviceTickets.status, createdAt: serviceTickets.createdAt, customerId: serviceTickets.customerId })
    .from(serviceTickets).where(inArray(serviceTickets.status, [...OPEN_STATUSES])).orderBy(desc(serviceTickets.createdAt));
}

/** Free work logged in a period (plan 5.8: "see how much free work you're doing"). */
export async function freeWorkSummary(db: Db, days = 30) {
  const [r] = (await db.execute(sql`select coalesce(sum(minutes), 0)::int as minutes, count(*)::int as n, count(distinct ticket_id)::int as tickets
    from core.service_work_logs where free and worked_on > (current_date - ${days}::int)`)).rows as Row[];
  return { days, minutes: Number(r?.minutes ?? 0), entries: Number(r?.n ?? 0), tickets: Number(r?.tickets ?? 0) };
}

/** Billing: billable hours × rate, then Ben's approval. Covered and warranty work is never billed. */
export async function prepareBilling(db: Db, t: ServiceTicket) {
  if (['pending_approval', 'approved', 'invoiced'].includes(t.billingStatus)) throw conflict('This ticket’s billing is already prepared and sent for approval.', 'billing_locked');
  if (t.coverage !== 'billable') throw badRequest('Covered and warranty work is not billed. Change the ticket to billable first.', 'not_billable');
  if(!(await db.execute(sql`select 1 from core.service_commitments where ticket_id=${t.id} and basis='billable'`)).rowCount) throw conflict('A manager must confirm billable coverage.');
  const view = await ticketView(db, t, true);
  if (view.minutes.billable <= 0) throw badRequest('There is no billable time on this ticket yet. Log the work or clock it as a service call in Timeclock.');
  const rate = await serviceRateCents(db);
  const minutes = view.minutes.billable;
  const amount = serviceAmountCents(minutes, rate);
  const [row] = await db.update(serviceTickets).set({
    billingStatus: 'pending_approval', billingMinutes: minutes, billingRateCents: rate, billingAmountCents: amount, billingPreparedAt: new Date(), updatedAt: new Date(),
  }).where(and(eq(serviceTickets.id, t.id))).returning();
  return row!;
}
