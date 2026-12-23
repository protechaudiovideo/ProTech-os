// Ties the Proposals module to the CRM (plan §3: everything hangs off the customer).
//  - Every Fieldline client is linked to a ProTech OS customer: matched by email, then phone, then name +
//    address (the CRM's matching rules). No match creates the customer; several matches go to the CRM
//    review list, and the link follows Ben's answer there.
//  - Saved proposal copies and recorded approvals appear on the customer's timeline.
import { splitAddress } from '@shared/proposals/address';
import { and, eq, inArray } from 'drizzle-orm';
import { contacts, customers, matchReviews, properties, timelineEvents } from '@shared/schema';
import { getDb, type Db } from '../db';
import { matchCustomer } from '../crm/matching';
import { addTimeline } from '../crm/timeline';
import type { AppContext } from './context';

interface UnlinkedClient {
  id: string;
  name: string;
  contact: string;
  email: string;
  phone: string;
  address: string;
}

const SOURCE = 'proposals';

async function createCustomer(db: Db, c: UnlinkedClient): Promise<string> {
  return db.transaction(async (t) => {
    const [row] = await t
      .insert(customers)
      .values({ displayName: c.name, email: c.email || null, phone: c.phone || null, source: SOURCE })
      .returning({ id: customers.id });
    if (c.contact && c.contact.trim().toLowerCase() !== c.name.trim().toLowerCase()) {
      await t.insert(contacts).values({ customerId: row!.id, name: c.contact, email: c.email || null, phone: c.phone || null, isPrimary: true });
    }
    if (c.address.trim()) {
      const a = splitAddress(c.address);
      await t.insert(properties).values({ customerId: row!.id, address1: a.street, city: a.city || null, state: a.state || null, postalCode: a.zip || null });
    }
    return row!.id;
  });
}

// The preview and the bulk action must both honor existing review decisions before matching.
async function planClientLink(db: Db, c: UnlinkedClient) {
  const [review] = await db.select().from(matchReviews).where(and(eq(matchReviews.source, SOURCE), eq(matchReviews.sourceRef, c.id)));
  if (review) {
    if (review.status === 'pending') return { status: 'pending' } as const;
    return review.resolvedCustomerId
      ? { status: 'matched', customerId: review.resolvedCustomerId, method: 'review' } as const
      : { status: 'none' } as const;
  }
  return matchCustomer(db, { email: c.email, phone: c.phone, name: c.name, address1: splitAddress(c.address).street });
}

export async function previewClientLinks(ctx: AppContext, tenantId: string, db: Db, limit: number, after = '') {
  const rows = await ctx.db.prepare(
    'SELECT id, name, contact, email, phone, address FROM clients WHERE tenant_id = ? AND customer_id IS NULL AND id > ? ORDER BY id LIMIT ?',
  ).all<UnlinkedClient>(tenantId, after, limit + 1);
  const clients = [];
  for (const client of rows.slice(0, limit)) {
    const m = await planClientLink(db, client);
    const action = m.status === 'matched' ? { action: 'link', customerId: m.customerId, method: m.method }
      : m.status === 'several' ? { action: 'review', candidates: m.candidateIds.length, method: m.method }
      : { action: m.status === 'pending' ? 'await_review' : 'create_customer' };
    clients.push({ clientId: client.id, name: client.name, ...action });
  }
  return { clients, nextAfter: rows.length > limit ? rows[limit - 1]!.id : null };
}

/** Links every unlinked Fieldline client of the tenant. Safe to run repeatedly. */
export async function linkClientsToCustomers(ctx: AppContext, tenantId: string, db: Db = getDb()): Promise<void> {
  const rows = await ctx.db
    .prepare('SELECT id, name, contact, email, phone, address FROM clients WHERE tenant_id = ? AND customer_id IS NULL')
    .all<UnlinkedClient>(tenantId);
  for (const c of rows) {
    const m = await planClientLink(db, c);
    if (m.status === 'pending') continue;
    if (m.status === 'several') {
      await db
        .insert(matchReviews)
        .values({
          source: SOURCE, sourceRef: c.id, label: `Proposals client: ${c.name}`, reason: 'several_matches',
          details: { email: c.email, phone: c.phone, address: c.address, contact: c.contact, candidateIds: m.candidateIds, method: m.method },
        })
        .onConflictDoNothing();
      continue;
    }
    const customerId = m.status === 'matched' ? m.customerId : await createCustomer(db, c);
    await ctx.db.prepare('UPDATE clients SET customer_id = ? WHERE tenant_id = ? AND id = ? AND customer_id IS NULL').run(customerId, tenantId, c.id);
  }
  await addProposalTimeline(ctx, tenantId, db);
}

/** Saved proposal copies and recorded approvals, once each, on the linked customer's timeline. */
export async function addProposalTimeline(ctx: AppContext, tenantId: string, db: Db = getDb()): Promise<void> {
  const events = await ctx.db
    .prepare(
      `SELECT e.id, e.kind, e.actor_name, e.approver_name, e.created_at, p.quote_number, p.quote_version, p.quote_id, c.customer_id
         FROM publication_events e
         JOIN publications p ON p.id = e.publication_id AND p.tenant_id = e.tenant_id
         JOIN quotes q ON q.id = p.quote_id AND q.tenant_id = p.tenant_id
         JOIN opportunities o ON o.id = q.opportunity_id AND o.tenant_id = q.tenant_id
         JOIN clients c ON c.id = o.client_id AND c.tenant_id = o.tenant_id
        WHERE e.tenant_id = ? AND c.customer_id IS NOT NULL
        ORDER BY e.created_at DESC
        LIMIT 200`,
    )
    .all<{ id: string; kind: string; actor_name: string; approver_name: string; created_at: string; quote_number: string; quote_version: number; quote_id: string; customer_id: string }>(tenantId);
  if (!events.length) return;
  const done = new Set(
    (await db
      .select({ ref: timelineEvents.sourceRef })
      .from(timelineEvents)
      .where(and(eq(timelineEvents.module, SOURCE), inArray(timelineEvents.sourceRef, events.map((e) => e.id))))).map((r) => r.ref),
  );
  for (const e of events) {
    if (done.has(e.id)) continue;
    const label = `Proposal ${e.quote_number} v${e.quote_version}`;
    await addTimeline(db, {
      customerId: e.customer_id,
      kind: 'proposal',
      module: SOURCE,
      sourceRef: e.id,
      occurredAt: new Date(e.created_at),
      title: e.kind === 'offline_acceptance' ? `${label} approved` : e.kind === 'signed_acceptance' ? `${label} accepted and signed` : `${label}: fixed copy saved`,
      body: e.kind === 'offline_acceptance' ? `Approval reported by ${e.approver_name}, recorded by ${e.actor_name}.` : e.kind === 'signed_acceptance' ? `Signed by ${e.approver_name} with ProTech Sign.` : `Saved by ${e.actor_name}.`,
    });
  }
}
