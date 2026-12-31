// The matching review list (Customers "manage"), the read-only D-Tools import status (D-51 removed the import), plus the timeline
// import that history from Notion and other sources comes in through (Customers "edit").
import { finishReview, restoreCustomer } from './review-actions';
import { Router } from 'express';
import { and, desc, eq, inArray, isNotNull, isNull, notLike, sql } from 'drizzle-orm';
import { z } from 'zod';
import { customerLinks, customers, leads, matchReviews, products, projects, salesInquiries, syncRuns, timelineEvents } from '@shared/schema';
import type { Db } from '../db';
import { badRequest, conflict, notFound, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import { dtoolsConfigured } from '../integrations/dtools';
import { dtoolsRemoved } from '../lib/dtools-removed';
import { lastDToolsRun } from './dtools-sync';
import { getCutover } from '../datamove/dtools/cutover';
import { matchCustomer, sameAddressCustomers, sameNameCustomers, type MatchResult } from './matching';
import { visibleCustomer } from './visible';
import { addTimeline, TIMELINE_KINDS } from './timeline';
import { JOB_LINK_REVIEW_PREFIX } from '@shared/job-links';

export const importEvent = z.object({
  sourceRef: z.string().trim().min(1).max(200),
  kind: z.enum(TIMELINE_KINDS),
  occurredAt: z.string().datetime({ offset: true }),
  title: z.string().trim().min(1).max(300),
  body: z.string().max(50_000).optional().nullable(),
  customerId: z.string().uuid().optional(),
  match: z.object({ email: z.string().max(254).optional().nullable(), phone: z.string().max(40).optional().nullable(), name: z.string().max(200).optional().nullable(), address1: z.string().max(200).optional().nullable() }).optional(),
  /** Events from one source record (e.g. one Notion client profile) share one review item. */
  group: z.string().trim().min(1).max(200).optional(),
  groupLabel: z.string().trim().min(1).max(300).optional(),
});
export const importBody = z.object({ source: z.string().trim().regex(/^[a-z0-9-]{2,40}$/, 'Use lowercase letters, numbers and dashes'), events: z.array(importEvent).min(1).max(500) });

type ImportEvent = z.infer<typeof importEvent>;
type StoredEvent = { sourceRef: string; kind: (typeof TIMELINE_KINDS)[number]; title: string; body: string | null; occurredAt: string };
const stored = (e: ImportEvent): StoredEvent => ({ sourceRef: e.sourceRef, kind: e.kind, title: e.title, body: e.body ?? null, occurredAt: e.occurredAt });

async function addImported(db: Db, source: string, customerId: string, e: StoredEvent, actorUserId: string | null) {
  return addTimeline(db, { customerId, kind: e.kind, title: e.title, body: e.body, occurredAt: new Date(e.occurredAt), module: source, sourceRef: e.sourceRef, actorUserId });
}

/**
 * Timeline import (plan §3). Matched events are added. The rest wait on the review list, one item
 * per source record; once Ben picks the customer there, later imports of that record go straight
 * to that customer, and a dismissed record is skipped. Safe to run again.
 */
export async function importTimeline(db: Db, input: z.infer<typeof importBody>, actorUserId: string | null) {
  const source = `import:${input.source}`;
  const counts = { added: 0, alreadyThere: 0, toReview: 0, skipped: 0 };
  const matchCache = new Map<string, MatchResult>();
  for (const e of input.events) {
    const reviewRef = e.group ?? e.sourceRef;
    let customerId = e.customerId;
    let candidates: string[] = [];
    let reason = 'no_match';
    let review: typeof matchReviews.$inferSelect | undefined;
    if (!customerId) [review] = await db.select().from(matchReviews).where(and(eq(matchReviews.source, source), eq(matchReviews.sourceRef, reviewRef)));
    if (!customerId && review?.status === 'dismissed') {
      counts.skipped++;
      continue;
    }
    if (!customerId && review?.status === 'resolved' && review.resolvedCustomerId) customerId = review.resolvedCustomerId;
    if (!customerId && e.match) {
      const key = JSON.stringify(e.match);
      const m = matchCache.get(key) ?? (await matchCustomer(db, e.match));
      matchCache.set(key, m);
      if (m.status === 'matched') customerId = m.customerId;
      else if (m.status === 'several') [candidates, reason] = [m.candidateIds, 'several_matches'];
      else {
        // Same name, or same address under another name (a business filed under its owner):
        // offered as suggestions, never linked automatically.
        const byName = await sameNameCustomers(db, e.match.name);
        const byAddress = await sameAddressCustomers(db, e.match.address1);
        candidates = [...new Set([...byName, ...byAddress])];
        if (byName.length) reason = 'same_name_only';
        else if (byAddress.length) reason = 'same_address_only';
      }
    }
    if (customerId) {
      if (await addImported(db, source, customerId, stored(e), actorUserId)) counts.added++;
      else counts.alreadyThere++;
      continue;
    }
    if (review) {
      const events = ((review.payload as { events?: StoredEvent[] } | null)?.events ?? []);
      if (events.some((x) => x.sourceRef === e.sourceRef)) counts.alreadyThere++;
      else {
        await db.update(matchReviews).set({ payload: { events: [...events, stored(e)] } }).where(eq(matchReviews.id, review.id));
        counts.toReview++;
      }
      continue;
    }
    await db.insert(matchReviews).values({
      source, sourceRef: reviewRef, label: e.groupLabel ?? e.title,
      reason,
      details: { match: e.match ?? null, candidateIds: candidates }, payload: { events: [stored(e)] },
    });
    counts.toReview++;
  }
  return counts;
}

// Manual review may only transfer the records handled in foldInto. Never
// infer that signed, site-bound or financial work belongs to another client.
async function guardDuplicate(tx: Db, group: string[], affected: string[], hide: boolean) {
  // Serialize overlapping reviews and lock job ownership while checking dependencies.
  const people = await tx.select({ id: customers.id }).from(customers)
    .where(and(inArray(customers.id, group), visibleCustomer())).orderBy(customers.id).for('update');
  if (people.length !== group.length || !affected.length) throw conflict('The customer records changed. Review the current clients again.');
  const jobs = await tx.select({ id: projects.id, propertyId: projects.propertyId }).from(projects)
    .where(inArray(projects.customerId, affected)).orderBy(projects.id).for('update');
  if (jobs.some(j => hide || j.propertyId)) {
    throw conflict('This client has a linked job or installation site. Review the project links before hiding or merging.', 'customer_dependencies');
  }

  // Only fixed app relations and column names appear here. Check in one query
  // and return no details from modules the reviewer may not have access to.
  const uses = (tables: string[], column: string, ids: string[]) => tables.map(table => {
    const [schema, name] = table.split('.');
    return sql`exists (select 1 from ${sql.identifier(schema)}.${sql.identifier(name)} where ${inArray(sql`${sql.identifier(column)}`, ids)})`;
  });
  const blocked = uses([
    'core.properties', 'core.contacts', 'core.photos', 'core.photo_work_confirmations', 'datamove.companycam_projects',
    'proposals.clients', 'proposals.signature_requests', 'proposals.consultations', 'intake.intakes', 'sign.documents',
    'core.client_portals', 'core.client_documents', 'core.client_portal_invoices', 'core.client_portal_payments',
    'core.invoices', 'core.payments', 'core.accounting_records', 'core.dtools_archive', 'core.drive_folders',
    'core.service_sites', 'core.service_plans', 'core.service_tickets', 'core.service_contracts', 'core.service_payers',
    'core.service_choices', 'core.job_access_requests', 'core.inquiry_visit_links', 'core.calendar_bookings',
    'core.integration_events', 'core.meeting_notes', 'core.inbox_items',
    ...(hide ? ['core.leads', 'core.sales_inquiries', 'core.client_archive', 'projects.field_reports', 'core.customer_links', 'core.timeline_events'] : []),
  ], 'customer_id', affected);
  blocked.push(
    ...uses(['purchasing.job_flags'], 'deposit_customer_id', affected),
    sql`exists (select 1 from core.leads where ${inArray(leads.customerId, affected)} and property_id is not null)`,
    sql`exists (select 1 from core.accounting_links where local_type='customer' and ${inArray(sql`local_id`, affected)})`,
    sql`exists (select 1 from proposals.dt_history h join core.customers c on c.dtools_id=h.parent_id
      where ${inArray(sql`c.id`, affected)} and h.published)`,
  );
  if (hide) blocked.push(...uses(['core.customers'], 'merged_into_id', affected));
  if (jobs.length) {
    const ids = jobs.map(j => j.id);
    blocked.push(
      ...uses(['core.calendar_bookings'], 'project_id', ids),
      ...uses(['timeclock.projects', 'projects.projects', 'rackbuilder.projects', 'layout.plans', 'kgear.projects',
        'origin.saved_configs', 'proposals.projects', 'proposals.opportunities', 'proposals.job_handoffs',
        'proposals.change_order_links', 'intake.intakes', 'purchasing.orders', 'purchasing.requests', 'purchasing.job_flags',
        'core.inbox_items'], 'core_project_id', ids),
      ...uses(['core.photos', 'datamove.companycam_projects', 'core.accounting_records', 'core.invoices', 'core.payments',
        'core.invoice_milestones', 'core.change_orders', 'core.change_order_items', 'core.client_portals', 'core.client_documents', 'core.job_lifecycle',
        'core.job_access_requests', 'core.field_visits', 'core.service_plans', 'core.service_tickets', 'core.service_contracts',
        'core.service_choices', 'core.drive_folders', 'projects.accepted_equipment', 'rackbuilder.draft_requests',
        'core.invoice_reminders', 'core.invoice_schedules', 'core.job_billing_evidence', 'core.job_budgets', 'core.job_profit_reviews',
        'core.client_comms', 'core.client_sends', 'core.daily_reports', 'core.engineering_field', 'core.job_closeout',
        'core.job_handovers', 'core.job_kickoff_events', 'core.job_logins', 'core.job_punch_items', 'core.lifecycle_purchase_requests',
        'core.parking_tickets', 'core.service_checkin_events', 'core.service_guide_reviews', 'core.site_equipment',
        'projects.conduit_plans', 'projects.equipment_deadlines', 'projects.project_note_photos'], 'job_id', ids),
      sql`exists (select 1 from core.accounting_links where local_type='job' and ${inArray(sql`local_id`, ids)})`,
    );
  }
  const result = await tx.execute(sql`select 1 where ${sql.join(blocked, sql` or `)}`);
  if (result.rows.length) {
    throw conflict('This client has linked records that would stay behind. Review sites, project history and account links before hiding or merging.', 'customer_dependencies');
  }
}

/** Folds duplicate D-Tools records into the one kept: its leads, projects and history move over. */
async function foldInto(db: Db, keepId: string, otherIds: string[], actorUserId: string) {
  await db.transaction(async (tx) => {
    const others = await tx.select().from(customers).where(inArray(customers.id, otherIds));
    for (const o of others) {
      await tx.update(leads).set({ customerId: keepId }).where(eq(leads.customerId, o.id));
      await tx.update(salesInquiries).set({ customerId: keepId }).where(eq(salesInquiries.customerId, o.id));
      await tx.update(projects).set({ customerId: keepId }).where(eq(projects.customerId, o.id));
      await tx.update(timelineEvents).set({ customerId: keepId }).where(eq(timelineEvents.customerId, o.id));
      await tx.execute(sql`update core.client_archive set customer_id=${keepId}, updated_at=now() where customer_id=${o.id}`);
      await tx.execute(sql`update projects.field_reports set customer_id=${keepId}, revision=revision+1, updated_at=now(),
        updated_by_id=${actorUserId} where customer_id=${o.id}`);
      await tx.update(customerLinks).set({ revokedAt: new Date() }).where(and(eq(customerLinks.customerId, o.id), isNull(customerLinks.revokedAt)));
      await tx.update(customers).set({ mergedIntoId: keepId, updatedById: actorUserId, updatedAt: new Date() }).where(eq(customers.id, o.id));
      if (o.notes?.trim()) {
        await tx.update(customers).set({ notes: sql`concat_ws(E'\n\n', ${customers.notes}, ${`From the duplicate record ${o.number ?? o.displayName}: ${o.notes}`})` }).where(eq(customers.id, keepId));
      }
    }
    // Customers already folded into a record that is now folded point at the kept one.
    await tx.update(customers).set({ mergedIntoId: keepId }).where(inArray(customers.mergedIntoId, otherIds));
  });
}

export function crmAdminRoutes(db: Db) {
  const r = Router();
  const manage = requireModule('crm', 'manage');
  const edit = requireModule('crm', 'edit');

  r.get('/dtools/status', manage, async (_req, res) => {
    const [[c], [p], [pr], last, recent] = await Promise.all([
      db.select({ n: sql<number>`count(*)::int` }).from(customers).where(isNotNull(customers.dtoolsId)),
      db.select({ n: sql<number>`count(*)::int` }).from(projects).where(isNotNull(projects.dtoolsId)),
      db.select({ n: sql<number>`count(*)::int` }).from(products).where(isNotNull(products.dtoolsId)),
      lastDToolsRun(db),
      db.select().from(syncRuns).where(eq(syncRuns.source, 'dtools')).orderBy(desc(syncRuns.startedAt)).limit(10),
    ]);
    const cut = await getCutover(db);
    res.json({
      configured: dtoolsConfigured(), imported: { customers: c?.n ?? 0, projects: p?.n ?? 0, products: pr?.n ?? 0 }, lastRun: last, recentRuns: recent,
      cutOver: cut?.active ? { at: cut.cutAt, by: cut.cutByName } : null,
    });
  });

  // D-51: D-Tools is no longer used: the connection test and the import answer 410 Gone (the status above is read-only).
  r.post('/dtools/test', manage, dtoolsRemoved);
  r.post('/dtools/sync', manage, dtoolsRemoved);

  // ---------- Review list ----------

  // @mcp crm_duplicate_reviews
  r.get('/reviews', manage, async (req, res) => {
    const status = z.enum(['pending', 'resolved', 'dismissed', 'all']).default('pending').parse(req.query.status || undefined);
    // Job-link items (records not yet attached to a job) have their own Link review page (SPN-004).
    const notJobLink = notLike(matchReviews.source, `${JOB_LINK_REVIEW_PREFIX}%`);
    const rows = await db.select().from(matchReviews).where(status === 'all' ? notJobLink : and(eq(matchReviews.status, status), notJobLink)).orderBy(desc(matchReviews.createdAt)).limit(500);
    const ids = [...new Set(rows.flatMap((r) => [...((r.details as { customerIds?: string[]; candidateIds?: string[] } | null)?.customerIds ?? []), ...((r.details as { candidateIds?: string[] } | null)?.candidateIds ?? [])]))];
    const resolvedIds = rows.map((r) => r.resolvedCustomerId).filter((x): x is string => Boolean(x));
    const allIds = [...new Set([...ids, ...resolvedIds])];
    const people = allIds.length
      ? await db.select({
          id: customers.id, name: customers.displayName, number: customers.number, email: customers.email, phone: customers.phone, source: customers.source,
          mergedIntoId: customers.mergedIntoId, removedAt: customers.removedAt,
          projects: sql<number>`(select count(*)::int from core.projects pr where pr.customer_id = "customers"."id")`,
        }).from(customers).where(inArray(customers.id, allIds))
      : [];
    const [counts] = await db.select({
      pending: sql<number>`count(*) filter (where status = 'pending')::int`, resolved: sql<number>`count(*) filter (where status = 'resolved')::int`, dismissed: sql<number>`count(*) filter (where status = 'dismissed')::int`,
    }).from(matchReviews).where(notJobLink);
    res.json({ items: rows, customers: people, counts });
  });

  /**
   * Import item: attach it to a customer (its timeline events are added).
   * Possible duplicate: "different" (nothing changes), "same_person" (the others fold into
   * keepCustomerId) or "removed" (removeCustomerIds are hidden from ProTech OS; D-Tools is untouched).
   */
  // @mcp crm_decide_duplicate
  r.post('/reviews/:id/resolve', manage, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(
      z.object({
        customerId: z.string().uuid().optional(),
        outcome: z.enum(['different', 'same_person', 'removed']).optional(),
        keepCustomerId: z.string().uuid().optional(),
        removeCustomerIds: z.array(z.string().uuid()).min(1).optional(),
      }),
      req,
    );
    const outcome = await db.transaction(async tx => {
      const [row] = await tx.select().from(matchReviews).where(eq(matchReviews.id, id)).for('update');
      if (!row || row.source.startsWith(JOB_LINK_REVIEW_PREFIX)) throw notFound();
      if (row.status !== 'pending') throw conflict('Already handled.');
      const p = currentPrincipal(req);
      let outcome: string;
      let resolvedCustomerId: string | null = null;
      if (row.source.startsWith('import:')) {
        if (!body.customerId) throw badRequest('Pick the customer this belongs to.');
        const [c] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.id, body.customerId), visibleCustomer()));
        if (!c) throw badRequest('That customer does not exist.');
        const payload = row.payload as { events?: StoredEvent[] } | null;
        for (const e of payload?.events ?? []) await addImported(tx, row.source, body.customerId, e, p.userId);
        outcome = 'attached';
        resolvedCustomerId = body.customerId;
      } else {
        const group: string[] = (row.details as { customerIds?: string[] } | null)?.customerIds ?? [];
        outcome = body.outcome ?? 'different';
        if (outcome === 'same_person') {
          if (!body.keepCustomerId || !group.includes(body.keepCustomerId)) throw badRequest('Pick which record to keep.');
          const others = group.filter(g => g !== body.keepCustomerId);
          await guardDuplicate(tx, group, others, false);
          await foldInto(tx, body.keepCustomerId, others, p.userId);
          const folded = await tx.select({ number: customers.number, name: customers.displayName }).from(customers).where(inArray(customers.id, others));
          await addTimeline(tx, { customerId: body.keepCustomerId, kind: 'note', title: `Duplicate record ${folded.map((f) => f.number ?? f.name).join(', ')} folded into this customer (same person)`, actorUserId: p.userId });
          resolvedCustomerId = body.keepCustomerId;
        }
        if (outcome === 'removed') {
          const ids = body.removeCustomerIds ?? [];
          if (!ids.length || ids.some((r) => !group.includes(r))) throw badRequest('Pick the record to remove.');
          await guardDuplicate(tx, group, ids, true);
          await tx.update(customers).set({ removedAt: new Date(), updatedById: p.userId, updatedAt: new Date() }).where(inArray(customers.id, ids));
        }
      }
      await finishReview(tx, req, id, outcome, resolvedCustomerId, body);
      return outcome;
    });
    res.json({ ok: true, outcome });
  });

  /** Puts a folded or removed customer back. */
  // @mcp crm_restore_customer
  r.post('/customers/:id/restore', manage, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    await restoreCustomer(db, req, id);
    res.json({ ok: true });
  });

  // @mcp crm_decide_duplicate
  r.post('/reviews/:id/dismiss', manage, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    await db.transaction(tx => finishReview(tx, req, id, 'dismissed', null));
    res.json({ ok: true });
  });

  // ---------- Timeline import ----------

  r.post('/timeline/import', edit, async (req, res) => {
    const body = parseBody(importBody, req);
    const p = currentPrincipal(req);
    const [run] = await db.insert(syncRuns).values({ source: `import:${body.source}`, trigger: p.via === 'token' ? 'bot' : 'manual', startedById: p.userId }).returning();
    const counts = await importTimeline(db, body, p.userId);
    await db.update(syncRuns).set({ finishedAt: new Date(), status: 'ok', counts }).where(eq(syncRuns.id, run!.id));
    await audit(db, req, { module: 'crm', action: 'timeline.import', after: { source: body.source, events: body.events.length, ...counts } });
    res.json(counts);
  });

  r.post('/dtools/run-job', manage, dtoolsRemoved);

  return r;
}
