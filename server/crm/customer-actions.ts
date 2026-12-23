import { z } from 'zod';
import type { Request } from 'express';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { customers, properties, users, leads, followUps } from '@shared/schema';
import { currentPrincipal } from '../access/middleware';
import { conflict, notFound } from '../lib/http';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { easternDate } from '@shared/today';
import { directoryClient, visibleCustomer } from './visible';
import { opt, propertyInput } from './customer-records';
import { addTimeline } from './timeline';

export const customerInput = z.object({
  kind: z.enum(['residential', 'commercial']).default('residential'),
  displayName: z.string().trim().min(1).max(200),
  companyName: opt(),
  firstName: opt(100),
  lastName: opt(100),
  email: z.string().trim().toLowerCase().email().max(254).optional().nullable().or(z.literal('').transform(() => null)),
  phone: opt(40),
  mobile: opt(40),
  notes: opt(5000),
});

export const customerPatch = customerInput.extend({ kind: z.enum(['residential', 'commercial']) }).partial();

export async function createCustomer(db: Db, req: Request, body: z.infer<typeof customerInput> & { property?: z.infer<typeof propertyInput> }, requestId?: string) {
  const p = currentPrincipal(req);
  const { property, ...customer } = body;
  return db.transaction(async tx => {
    const [row] = await tx.insert(customers).values({ ...customer, id: requestId, source: 'manual',
      createdById: p.userId, updatedById: p.userId }).onConflictDoNothing({ target: customers.id }).returning();
    if (!row) throw conflict('Customer ID already used. Read the requestId with crm_get_customer before retrying.');
    if (property) await tx.insert(properties).values({ ...property, customerId: row.id });
    await addTimeline(tx, { customerId: row.id, kind: 'note', title: `Customer added by ${p.name}`, actorUserId: p.userId });
    await audit(tx, req, { module: 'crm', action: 'customer.created', entity: 'customer', entityId: row.id, after: body });
    return row;
  });
}

export async function saveCustomer(db: Db, req: Request, id: string, body: z.infer<typeof customerPatch>, expected?: string) {
  const p = currentPrincipal(req);
  return db.transaction(async tx => {
    const [before] = await tx.select().from(customers).where(and(eq(customers.id, id), expected ? visibleCustomer() : undefined)).for('update');
    if (!before) throw notFound();
    if (expected && Date.parse(expected) !== before.updatedAt.getTime()) throw conflict('Customer changed. Read the customer again.');
    const updatedAt = new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1));
    const [after] = await tx.update(customers).set({ ...body, updatedById: p.userId, updatedAt }).where(eq(customers.id, id)).returning();
    const changed = (record: object) => Object.fromEntries(Object.keys(body).map(key => [key, Reflect.get(record, key)]));
    await audit(tx, req, { module: 'crm', action: 'customer.updated', entity: 'customer', entityId: id,
      before: expected ? changed(before) : before, after: expected ? changed(after!) : after });
    return after!;
  });
}

export const crmAssignees = (db: Db) => db.select({ id: users.id, name: users.name }).from(users)
  .where(eq(users.isActive, true)).orderBy(asc(users.name), users.id);

export async function crmSummary(db: Db, userId: string) {
    const today = easternDate();
    const [[c], [l], [due]] = await Promise.all([
      db.select({ n: sql<number>`count(*)::int` }).from(customers).where(and(eq(customers.isActive, true), visibleCustomer(), directoryClient())),
      db.select({ n: sql<number>`count(*)::int` }).from(leads).where(eq(leads.status, 'open')),
      db.select({ n: sql<number>`count(*)::int` }).from(followUps).where(and(isNull(followUps.doneAt), sql`${followUps.dueOn} <= ${today}`, eq(followUps.assigneeUserId, userId))),
    ]);
    return { customers: c?.n ?? 0, openLeads: l?.n ?? 0, myFollowUpsDue: due?.n ?? 0 };
}
