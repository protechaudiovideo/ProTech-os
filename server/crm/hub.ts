import { titledJobs } from './job-titles';
// The customer page as the hub (plan 5.11, CRM-HUB-xxx in docs/features/crm.md): one read endpoint per tab, each
// checking the module it reads from. All read-only; the modules own the records and their changes.
//   GET /api/crm/customers/:id/hub        which tabs this person gets, with counts            (Customers view)
//   GET /api/crm/customers/:id/jobs       jobs with lifecycle stage and per-module counts     (Customers view)
//   GET /api/crm/customers/:id/proposals  Proposals opportunities, proposals and projects     (+ Proposals view)
//   GET /api/crm/customers/:id/documents  Sign documents and intakes                         (+ Sign / Intake view)
//   GET /api/crm/customers/:id/messages   Auto SMS texts to and from the customer's phones    (+ Auto SMS view)
// Money: a job's price only for people who see scope prices (seesMoney: admins, Proposals, Account Balances);
// invoice amounts only for finance viewers (seesFinances: admins, Account Balances; D-39, MNY-002).
// The Service tab reads the Service module's own API (/api/service/tickets?customerId=, /api/service/plans).
import type { Router, Request } from 'express';
import { sql } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { canReadFinances, canReadScopePrices } from '../access/financial-activity';
import type { Db } from '../db';
import { forbidden, notFound, uuidParam } from '../lib/http';
import { currentPrincipal, hasScope, requireModule } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { getJobSummary } from '../spine/summary';
import { computeLifecycle } from '../lifecycle/stages';

type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);

/** Whether the person (or bot token) may read a module here. */
export function canRead(p: Principal, module: string) {
  return atLeast(p.access[module] ?? 'none', 'view') && hasScope(p, module, 'view');
}

const JOB_LIMIT = 25;

/** The last 10 digits of every phone on the customer and its contacts (how Auto SMS numbers are matched). */
export async function customerPhones(db: Db, customerId: string): Promise<string[]> {
  const rows = (await db.execute(sql`select phone, mobile from core.customers where id = ${customerId}
    union all select phone, mobile from core.contacts where customer_id = ${customerId}`)).rows as Row[];
  const out = new Set<string>();
  for (const r of rows) for (const v of [r.phone, r.mobile]) {
    const digits = String(v ?? '').replace(/\D/g, '');
    if (digits.length >= 10) out.add(digits.slice(-10));
  }
  return [...out];
}

const inList = (list: string[]) => sql.join(list.map((v) => sql`${v}`), sql`, `);
const last10 = (col: ReturnType<typeof sql>) => sql`right(regexp_replace(coalesce(${col}, ''), '[^0-9]', '', 'g'), 10)`;

async function customerOr404(db: Db, req: Request) {
  const id = uuidParam.parse(req.params.id);
  const [c] = (await db.execute(sql`select id, display_name from core.customers where id = ${id}`)).rows as Row[];
  if (!c) throw notFound();
  return { id, name: String(c.display_name) };
}

export async function customerJobs(db: Db, p: Principal, customerId: string) {
  const rows = (await db.execute(sql`select id, name, number, status, dtools_stage_group, dtools_stage, price_cents, project_manager
    from core.projects where customer_id = ${customerId}
    order by (status = 'active') desc, dtools_created_at desc nulls last, created_at desc limit ${JOB_LIMIT}`)).rows as Row[];
  const money = canReadScopePrices(p);
  const finances = canReadFinances(p);
  const invoices = new Map<string, Row>();
  if (finances && rows.length) {
    const inv = (await db.execute(sql`select s.job_id, s.total_cents,
        coalesce(sum(m.amount_cents) filter (where m.invoiced_at is not null), 0)::bigint as invoiced,
        coalesce(sum(coalesce(m.paid_cents, m.amount_cents)) filter (where m.paid_at is not null), 0)::bigint as paid
      from core.invoice_schedules s left join core.invoice_milestones m on m.job_id = s.job_id and m.archived_at is null
      where s.job_id in (${inList(rows.map((r) => String(r.id)))}) group by s.job_id, s.total_cents`)).rows as Row[];
    for (const r of inv) invoices.set(String(r.job_id), r);
  }
  const counts = { projects: canRead(p, 'projects'), timeclock: canRead(p, 'timeclock'), protrack: canRead(p, 'protrack'), rackbuilder: canRead(p, 'rackbuilder') };
  const jobs = [];
  for (const r of rows) {
    const id = String(r.id);
    const [summary, life] = await Promise.all([getJobSummary(db, id), computeLifecycle(db, id, p).catch(() => null)]);
    const done = life ? life.stages.filter((s) => s.done).length : null;
    const inv = invoices.get(id);
    jobs.push({
      id, name: String(r.name), number: str(r.number), status: String(r.status), projectManager: str(r.project_manager),
      dtoolsStage: [r.dtools_stage_group, r.dtools_stage].filter(Boolean).join(' · ') || null,
      stage: life ? { key: life.current?.key ?? null, label: life.current?.label ?? 'All stages done', done, total: life.stages.length } : null,
      counts: {
        equipmentLines: counts.projects ? summary?.counts.equipmentLines ?? 0 : null,
        racks: counts.rackbuilder ? summary?.counts.racks ?? 0 : null,
        packages: counts.protrack ? summary?.counts.packages ?? 0 : null,
        timeEntries: counts.timeclock ? summary?.counts.timeEntries ?? 0 : null,
      },
      ...(money ? { priceCents: r.price_cents === null ? null : Number(r.price_cents) } : {}),
      ...(finances ? {
        invoices: inv ? { totalCents: Number(inv.total_cents), invoicedCents: Number(inv.invoiced), paidCents: Number(inv.paid), owedCents: Number(inv.invoiced) - Number(inv.paid) } : null,
      } : {}),
    });
  }
  return { jobs: await titledJobs(db, p, jobs), seesMoney: money, seesFinances: finances };
}

export async function customerProposals(db: Db, customerId: string) {
  const clients = (await db.execute(sql`select id, name from proposals.clients where customer_id = ${customerId}`)).rows as Row[];
  if (!clients.length) return { clients: [], opportunities: [], projects: [] };
  const ids = clients.map((c) => String(c.id));
  const opps = (await db.execute(sql`select o.id, o.name, o.stage, o.target_date, o.updated_at,
      q.id as quote_id, q.number as quote_number, q.version as quote_version, q.status as quote_status, q.total_cents as quote_total, q.updated_at as quote_updated
    from proposals.opportunities o
    left join lateral (select * from proposals.quotes q where q.opportunity_id = o.id order by q.version desc limit 1) q on true
    where o.deleted_at is null and o.client_id in (${inList(ids)}) order by o.updated_at desc limit 100`)).rows as Row[];
  const projects = (await db.execute(sql`select id, number, name, status, contract_cents, updated_at from proposals.projects
    where client_id in (${inList(ids)}) order by updated_at desc limit 100`)).rows as Row[];
  return {
    clients: clients.map((c) => ({ id: String(c.id), name: String(c.name) })),
    opportunities: opps.map((o) => ({
      id: String(o.id), name: String(o.name), stage: String(o.stage), targetDate: str(o.target_date) || null, updatedAt: str(o.updated_at),
      latestQuote: o.quote_id ? { id: String(o.quote_id), number: String(o.quote_number), version: Number(o.quote_version), status: String(o.quote_status), totalCents: Number(o.quote_total) } : null,
    })),
    projects: projects.map((x) => ({ id: String(x.id), number: String(x.number), name: String(x.name), status: String(x.status), contractCents: Number(x.contract_cents), updatedAt: str(x.updated_at) })),
  };
}

export async function customerDocuments(db: Db, p: Principal, customerId: string) {
  const sign = canRead(p, 'sign');
  const intake = canRead(p, 'intake');
  const [docs, intakes] = await Promise.all([
    sign ? db.execute(sql`select id, title, status, sent_at, completed_at, updated_at from sign.documents where customer_id = ${customerId} and deleted_at is null order by updated_at desc limit 100`) : null,
    // Site history stays with the original customer, even if the job is reassigned.
    intake ? db.execute(sql`select id, name, updated_at from intake.intakes where customer_id = ${customerId}
      or (customer_id is null and core_project_id in (select id from core.projects where customer_id = ${customerId})) order by updated_at desc limit 100`) : null,
  ]);
  return {
    sign: sign ? ((docs?.rows ?? []) as Row[]).map((d) => ({ id: String(d.id), title: String(d.title), status: String(d.status), sentAt: iso(d.sent_at), completedAt: iso(d.completed_at), updatedAt: iso(d.updated_at) })) : null,
    intakes: intake ? ((intakes?.rows ?? []) as Row[]).map((i) => ({ id: String(i.id), name: String(i.name), updatedAt: iso(i.updated_at) })) : null,
  };
}

export async function customerMessages(db: Db, customerId: string) {
  const phones = await customerPhones(db, customerId);
  if (!phones.length) return { phones: [], messages: [] };
  const rows = (await db.execute(sql`select * from (
      select m.id, m.phone, m.direction::text as direction, m.body, m.status::text as status, coalesce(m.sent_at, m.scheduled_at, m.created_at) as at, e.raw_title as event_title
        from autosms.messages m left join autosms.events e on e.id = m.event_id where ${last10(sql`m.phone`)} in (${inList(phones)})
      union all
      select i.id, i.phone, 'inbound' as direction, i.body, null as status, i.created_at as at, null as event_title
        from autosms.inbound_messages i where ${last10(sql`i.phone`)} in (${inList(phones)})
    ) x order by at desc limit 200`)).rows as Row[];
  // An inbound reply can be stored in both tables; show it once.
  const seen = new Set<string>();
  const messages = [];
  for (const r of rows) {
    const key = `${r.direction}|${r.body}|${String(r.at).slice(0, 16)}`;
    if (r.direction === 'inbound' && seen.has(key)) continue;
    seen.add(key);
    messages.push({ id: String(r.id), phone: String(r.phone), direction: String(r.direction) as 'outbound' | 'inbound', body: String(r.body), status: str(r.status), at: iso(r.at), eventTitle: str(r.event_title) });
  }
  return { phones, messages };
}

export function registerCustomerHub(r: Router, db: Db) {
  const view = requireModule('crm', 'view');

  r.get('/customers/:id/hub', view, async (req, res) => {
    const p = currentPrincipal(req);
    const c = await customerOr404(db, req);
    const n = async (q: ReturnType<typeof sql>) => Number(((await db.execute(q)).rows[0] as Row | undefined)?.n ?? 0);
    const phones = canRead(p, 'autosms') ? await customerPhones(db, c.id) : [];
    const tabs = {
      jobs: await n(sql`select count(*)::int as n from core.projects where customer_id = ${c.id}`),
      proposals: canRead(p, 'proposals')
        ? await n(sql`select count(*)::int as n from proposals.opportunities o join proposals.clients cl on cl.id = o.client_id where cl.customer_id = ${c.id} and o.deleted_at is null`)
        : null,
      documents: canRead(p, 'sign') || canRead(p, 'intake')
        ? (canRead(p, 'sign') ? await n(sql`select count(*)::int as n from sign.documents where customer_id = ${c.id} and deleted_at is null`) : 0)
          + (canRead(p, 'intake') ? await n(sql`select count(*)::int as n from intake.intakes where customer_id = ${c.id} or (customer_id is null and core_project_id in (select id from core.projects where customer_id = ${c.id}))`) : 0)
        : null,
      messages: canRead(p, 'autosms')
        ? phones.length ? await n(sql`select ((select count(*) from autosms.messages where ${last10(sql`phone`)} in (${inList(phones)}))
            + (select count(*) from autosms.inbound_messages where ${last10(sql`phone`)} in (${inList(phones)})))::int as n`) : 0
        : null,
      service: canRead(p, 'service')
        ? await n(sql`select count(*)::int as n from core.service_tickets where customer_id = ${c.id} and status in ('new', 'scheduled', 'in_progress', 'waiting')`)
        : null,
    };
    res.json({ customerId: c.id, tabs });
  });

  r.get('/customers/:id/jobs', view, async (req, res) => {
    const c = await customerOr404(db, req);
    res.json(await customerJobs(db, currentPrincipal(req), c.id));
  });

  r.get('/customers/:id/proposals', view, async (req, res) => {
    const p = currentPrincipal(req);
    if (!canRead(p, 'proposals')) throw forbidden();
    const c = await customerOr404(db, req);
    res.json(await customerProposals(db, c.id));
  });

  r.get('/customers/:id/documents', view, async (req, res) => {
    const p = currentPrincipal(req);
    if (!canRead(p, 'sign') && !canRead(p, 'intake')) throw forbidden();
    const c = await customerOr404(db, req);
    res.json(await customerDocuments(db, p, c.id));
  });

  r.get('/customers/:id/messages', view, async (req, res) => {
    const p = currentPrincipal(req);
    if (!canRead(p, 'autosms')) throw forbidden();
    const c = await customerOr404(db, req);
    res.json(await customerMessages(db, c.id));
  });
}
