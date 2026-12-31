import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Request } from 'express';
import type { Db } from '../db';
import { currentPrincipal, hasScope } from '../access/middleware';
import { adminIds } from '../lifecycle/approvals';
import { addDays, localDate, localTime } from '../lifecycle/store';
import { notify } from '../platform/notifications';
import { audit } from '../core/audit';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { runsService, worksTickets, TICKET_CHANNELS } from '@shared/service';
import { seesFinances } from '@shared/money';

export const safetyPattern =
  /\b(fire|carbon monoxide|smoke|medical alert|burglary|panic|alarm down|life safety|emergency)\b/i;
export function checkNotes(...fields: unknown[]) {
  if (
    fields.some(
      (f) =>
        typeof f === 'string' &&
        /(?:password|passcode|pwd|pin|secret|api[_ -]?key)\s*(?:is|:|=)\s*\S+|https?:\/\/\S+:\S+@|sk_(?:live|test)_/i.test(
          f,
        ),
    )
  )
    throw badRequest('Remove credentials. Link approved documentation instead.');
}
export function responseDue(
  now: Date,
  terms: { staffed?: { day: number; open: number; close: number }[]; responseMinutes?: number },
) {
  if (!terms.responseMinutes || !terms.staffed?.length) return null;
  let left = terms.responseMinutes * 60000;
  // A 24/7 commitment is measured in elapsed minutes, even across midnight or a clock change.
  if (Array.from({length:7},(_,day)=>day).every(day=>terms.staffed!.some(w=>w.day===day && w.open===0 && w.close===24)))
    return new Date(now.getTime()+left);
  for (let i = 0; i < 90; i++) {
    const day = addDays(localDate(now), i),
      weekday = new Date(day + 'T12:00Z').getUTCDay();
    let cursor = +now;
    for (const w of terms.staffed.filter((w) => w.day === weekday).sort((a, b) => a.open - b.open)) {
      const from = Math.max(cursor, +localTime(day, w.open)),
        to = +localTime(day, w.close);
      if (to <= from) continue;
      if (to - from >= left) return new Date(from + left);
      left -= to - from;
      cursor = to;
    }
  }
  return null;
}
export async function supportAt(db: Db, site: string | null, day = localDate()) {
  if (!site) return;
  return (
    await db.execute(sql`select id,tier,cadence,ends,terms from core.service_contracts where site_id=${site}
 and family='support' and acceptance='accepted' and coverage='active' and starts<=${day} and ends>=${day}
 and cancellation not in ('cancelled','withdrawn') and (cancel_on is null or cancel_on>${day})`)
  ).rows[0];
}
export async function alertTeam(db: Db, id: string) {
  await notify(db, {
    userIds: await adminIds(db),
    module: 'service',
    kind: 'service_safety',
    title: 'Urgent safety report',
    body: 'Follow the site emergency and monitoring provider process immediately. This desk does not dispatch emergency services.',
    url: '/service/tickets/' + id,
    dedupeKey: 'service-safety:' + id,
  });
}
const text = z.string().trim().min(1).max(1000);
export const commitment = z
  .object({
    ticketId: z.uuid(),
    sourceRef: z.string().trim().min(1).max(200),
    channel: z.enum(TICKET_CHANNELS),
    body: text,
    visible: z.boolean().default(false),
    basis: z
      .enum(['review', 'remote', 'visit', 'discount', 'trip fee', 'warranty', 'punch list', 'monitoring', 'billable'])
      .optional(),
    system: text.optional(),
    nextAction: text.optional(),
    responded: z.boolean().optional(),
    updateBy: z.iso.datetime().optional(),
    waiting: text.optional(),
    escalation: text.optional(),
    confirmed: z.boolean().optional(),
    safety: z.boolean().optional(),
    parts: text.optional(),
    photoRef: z
      .url({ protocol: /^https$/ })
      .max(800)
      .optional(),
    costCents: z.number().int().nonnegative().max(100000000).optional(),
  })
  .strict();
export async function interact(db: Db, req: Request, x: z.infer<typeof commitment>) {
  const p = currentPrincipal(req);
  if (
    !worksTickets(p) ||
    !hasScope(p, 'service', 'edit') ||
    ((x.visible || x.basis || x.costCents != null) && (p.via !== 'session' || !runsService(p))) ||
    (x.costCents != null && !seesFinances(p))
  )
    throw forbidden();
  checkNotes(...Object.values(x));
  return db.transaction(async (tx) => {
    const [t] = (await tx.execute(sql`select id,site_id from core.service_tickets where id=${x.ticketId} for update`))
      .rows;
    if (!t) throw notFound('Ticket not found.');
    const key = x.ticketId;
    const added =
      await tx.execute(sql`insert into core.service_interactions(ticket_id,source_ref,channel,body,visible,actor)
   values(${key},${x.sourceRef},${x.channel},${x.body},${x.visible},${p.name}) on conflict do nothing returning id`);
    if (!added.rowCount) {
      if (
        !(
          await tx.execute(
            sql`select id from core.service_interactions where ticket_id=${key} and source_ref=${x.sourceRef} and body=${x.body} and channel=${x.channel}`,
          )
        ).rowCount
      )
        throw conflict('Source already used.');
      return { duplicate: true };
    }
    const safety = !!x.safety || safetyPattern.test(x.body);
    await tx.execute(sql`insert into core.service_commitments(ticket_id) values (${key}) on conflict do nothing`);
    await tx.execute(sql`update core.service_commitments set basis=coalesce(${x.basis ?? null},basis),system_ref=coalesce(${x.system ?? null},system_ref),
   next_action=coalesce(${x.nextAction ?? null},next_action),responded_at=coalesce(responded_at,case when ${!!x.responded} then now() end),
   update_by=coalesce(${x.updateBy ?? null}::timestamptz,update_by),waiting=coalesce(${x.waiting ?? null},waiting),escalation=coalesce(${x.escalation ?? null},escalation),
   confirmed_at=coalesce(confirmed_at,case when ${!!x.confirmed} then now() end),safety=safety or ${safety},parts=coalesce(${x.parts ?? null},parts),
   photo_ref=coalesce(${x.photoRef ?? null},photo_ref),cost_cents=coalesce(${x.costCents ?? null},cost_cents),updated_at=now() where ticket_id=${key}`);
    await tx.execute(
      sql`update core.service_tickets set updated_at=now(),priority=case when ${safety} then 'urgent' else priority end where id=${key}`,
    );
    await audit(tx, req, {
      module: 'service',
      action: 'ticket.interaction',
      entity: 'service_ticket',
      entityId: key,
      after: { id: added.rows[0].id, safety, visible: x.visible },
    });
    if (safety) await alertTeam(tx, key);
    return { duplicate: false, id: added.rows[0].id };
  });
}
export async function commitments(db: Db, ticketId?: string, prices = false) {
  const items = (
    await db.execute(sql`select t.id,t.number,t.title,t.status,t.assigned_user_id,t.site_id,t.scheduled_for,
  (to_jsonb(m)-'cost_cents') as commitment,${prices ? sql`m.cost_cents` : sql`null`} as cost_cents,
  coalesce((m.responded_at is null and m.respond_by<now()) or m.update_by<now() or t.scheduled_for<${localDate()},false) as overdue
  from core.service_tickets t left join core.service_commitments m on m.ticket_id=t.id
  where ${ticketId ? sql`t.id=${ticketId}` : sql`t.status not in ('closed','resolved')`} order by m.safety desc nulls last,overdue desc,t.created_at`)
  ).rows;
  const thread = ticketId
    ? (
        await db.execute(
          sql`select id,channel,body,actor,visible,created_at from core.service_interactions where ticket_id=${ticketId} order by created_at`,
        )
      ).rows
    : [];
  return { items, thread };
}

export async function followUp(db: Db, today = localDate()) {
  await db.transaction(async (tx) => {
    // Never advance a Stripe term locally. Apply human-approved changes only when the old subscription is off.
    await tx.execute(sql`update core.service_contracts set coverage='pending',collection='hold',updated_at=now()
    where coverage='active' and free_until<${today} and ends<=free_until and paid_through is null and billing_owner='complimentary'`);
    await tx.execute(sql`update core.service_contracts set cancellation='cancelled',coverage='ended',collection='hold',updated_at=now()
    where cancellation='scheduled' and cancel_on<=${today} and stripe_subscription is null and amendment is null`);
    await tx.execute(sql`update core.service_contracts set version=version+1,terms=amendment->'terms',tier=amendment->>'tier',
    amount_cents=(amendment->>'price')::integer,cadence=amendment->>'cadence',acceptance='pending',coverage='pending',
    "authorization"='missing',cleared=false,collection='hold',starts=cancel_on,ends=null,next_bill=null,cancel_on=null,
    cancellation='none',amendment=null,updated_at=now()
    where amendment is not null and cancel_on<=${today} and stripe_subscription is null and (ends is null or ends<${today})`);
    await tx.execute(sql`insert into core.service_reviews(contract_id,due)
    select c.id,(coalesce(c.day_one,c.starts)+make_interval(months=>floor(12.0*k/n)::int))::date
    from core.service_contracts c cross join lateral (select least(12,coalesce((terms->>'reviewsPerYear')::int,0)) n) r
    cross join lateral generate_series(1,r.n*20) as seq(k)
    where coverage='active' and acceptance='accepted' and coalesce(day_one,starts)+make_interval(months=>floor(12.0*k/nullif(n,0))::int)<=ends+1
    on conflict do nothing`);
  });
  const admins = await adminIds(db);
  const due = (
    await db.execute(
      sql`select id,free_until from core.service_contracts where free_until=${addDays(today, 7)} and coverage='active'`,
    )
  ).rows;
  for (const c of due)
    await notify(db, {
      userIds: admins,
      module: 'service',
      kind: 'service_expiry',
      title: 'Complimentary coverage ends in seven days',
      url: '/service/contracts/' + c.id,
      dedupeKey: 'service-free:' + c.id + ':' + c.free_until,
    });
  for (const t of (await commitments(db)).items.filter((t) => t.overdue))
    await notify(db, {
      userIds: t.assigned_user_id ? [String(t.assigned_user_id)] : admins,
      module: 'service',
      kind: 'service_overdue',
      title: 'Follow up on ticket #' + t.number,
      url: '/service/tickets/' + t.id,
      dedupeKey: 'service-due:' + t.id + ':' + today,
    });
}
