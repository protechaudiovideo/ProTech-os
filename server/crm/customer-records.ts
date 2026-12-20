import type { Request } from 'express';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { contacts, customers, properties } from '@shared/schema';
import type { Db } from '../db';
import { audit } from '../core/audit';
import { conflict, notFound } from '../lib/http';
import { visibleCustomer } from './visible';

export const opt = (max = 200) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
export const propertyInput = z.object({
  label: opt(100),
  address1: z.string().trim().min(1).max(200),
  address2: opt(),
  city: opt(100),
  state: opt(40),
  postalCode: opt(20),
  notes: opt(5000),
});

export const contactInput = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().toLowerCase().email().max(254).optional().nullable().or(z.literal('').transform(() => null)),
  phone: opt(40),
  mobile: opt(40),
  role: opt(100),
  notes: opt(5000),
  isPrimary: z.boolean().optional(),
});

type Property = z.infer<typeof propertyInput>;
type Contact = z.infer<typeof contactInput>;
type Create = { kind: 'property'; body: Property } | { kind: 'contact'; body: Contact };
type Update = { kind: 'property'; body: Partial<Property> } | { kind: 'contact'; body: Partial<Contact> };

async function lockCustomer(db: Db, customerId: string) {
  const [customer] = await db.select({ id: customers.id }).from(customers)
    .where(and(eq(customers.id, customerId), visibleCustomer())).for('share');
  if (!customer) throw notFound('Customer not found.');
}

// A caller-generated UUID becomes the new record ID. A repeated request may only
// recover a matching record under the same customer, never overwrite an existing one.
export function addCustomerRecord(db: Db, req: Request, customerId: string, entry: Create, requestId?: string) {
  return db.transaction(async tx => {
    await lockCustomer(tx, customerId);
    const [row] = entry.kind === 'property'
      ? await tx.insert(properties).values({ ...entry.body, customerId, id: requestId }).onConflictDoNothing().returning()
      : await tx.insert(contacts).values({ ...entry.body, customerId, id: requestId }).onConflictDoNothing().returning();
    if (!row && requestId) {
      const table = entry.kind === 'property' ? properties : contacts;
      const [existing] = await tx.select().from(table).where(and(eq(table.id, requestId), eq(table.customerId, customerId))).for('share');
      if (existing && Object.entries(entry.body).every(([key, value]) => Reflect.get(existing, key) === value)) return existing;
      throw conflict('Request ID already used. Check crm_get_customer before retrying.');
    }
    if (!row) throw conflict('Could not create the record.');
    await audit(tx, req, { module: 'crm', action: entry.kind + '.created', entity: entry.kind, entityId: row.id, after: row });
    return row;
  });
}

export function editCustomerRecord(db: Db, req: Request, id: string, entry: Update, guard?: { customerId: string; expectedUpdatedAt: string }) {
  return db.transaction(async tx => {
    const table = entry.kind === 'property' ? properties : contacts;
    if (guard) await lockCustomer(tx, guard.customerId);
    const [before] = await tx.select().from(table)
      .where(and(eq(table.id, id), guard ? eq(table.customerId, guard.customerId) : undefined)).for('update');
    if (!before) throw notFound();
    if (guard && before.updatedAt.getTime() !== Date.parse(guard.expectedUpdatedAt)) {
      throw conflict('Record changed. Read crm_get_customer before editing again.');
    }
    const updatedAt = new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1));
    const [after] = entry.kind === 'property'
      ? await tx.update(properties).set({ ...entry.body, updatedAt }).where(eq(properties.id, id)).returning()
      : await tx.update(contacts).set({ ...entry.body, updatedAt }).where(eq(contacts.id, id)).returning();
    await audit(tx, req, { module: 'crm', action: entry.kind + '.updated', entity: entry.kind, entityId: id,
      before: guard ? { customerId: guard.customerId, updatedAt: before.updatedAt, fields: Object.keys(entry.body) } : before,
      after: guard ? { customerId: guard.customerId, updatedAt, fields: Object.keys(entry.body) } : after });
    return after;
  });
}
