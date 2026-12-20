import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { contacts, customers, properties } from '@shared/schema';
import type { Db } from '../db';
import { conflict } from '../lib/http';

const field = z.string().max(250).nullable();
const address = z.object({
  address1: field,
  address2: field,
  city: field,
  state: field,
  postalCode: field,
  country: field,
});
const account = z.strictObject({
  accountNumber: z.string().regex(/^C-\d+$/),
  accountName: z.string().trim().min(1).max(200),
  customerId: z.string().uuid().nullable(),
  status: z.enum(['linked', 'new']),
  matchBasis: field,
  crmNumber: field,
  crmActive: z.boolean().nullable(),
  type: z.enum(['Individual', 'Business']),
  isActive: z.boolean(),
  email: field,
  phone: field,
  mobile: field,
  salesperson: field,
  billingAddress: address.strict().nullable(),
  sites: z.array(address.extend({ name: field }).strict()).max(50),
  contacts: z
    .array(
      z.strictObject({
        firstName: field,
        lastName: field,
        company: field,
        title: field,
        email: field,
        mobile: field,
        phone: field,
        isActive: z.boolean(),
        address: address.strict().nullable(),
      }),
    )
    .max(50),
});
type Account = z.infer<typeof account>;
type Address = z.infer<typeof address>;
type Tx = Pick<Db, 'select' | 'insert' | 'update' | 'execute'>;
type Row = { kind: string; key: string; data: Record<string, unknown> };
type Reach = Pick<Account, 'phone' | 'mobile' | 'email'>;
const norm = (s?: string | null) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const email = (s?: string | null) => s?.trim().toLowerCase() || '';
const phone = (s?: string | null) => (s || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
function street(a: Address) {
  return a.address1
    ? [a.address1, a.address2, a.city, a.state, a.postalCode?.slice(0, 5)].map(norm).join('|')
    : '';
}
function tokens(c: Reach) {
  return [email(c.email), phone(c.phone), phone(c.mobile)].filter(Boolean);
}
function identityKeys(a: Account) {
  return [
    norm(a.accountName),
    ...tokens(a),
    ...a.contacts.flatMap(tokens),
    ...[a.billingAddress, ...a.sites, ...a.contacts.map((c) => c.address)].map((s) => s && street(s)),
  ].filter((v): v is string => !!v);
}
function fail(number: string): never {
  throw conflict('D-Tools account ' + number + ' needs identity review. No customer changes were applied.');
}

async function create(tx: Tx, a: Account) {
  const first = a.contacts[0];
  const person = a.type === 'Individual';
  const [c] = await tx
    .insert(customers)
    .values({
      displayName: a.accountName,
      number: a.accountNumber,
      source: 'dtools',
      kind: person ? 'residential' : 'commercial',
      companyName: person ? null : a.accountName,
      firstName: person ? first?.firstName : null,
      lastName: person ? first?.lastName : null,
      email: a.email,
      phone: a.phone,
      mobile: a.mobile,
      isActive: a.isActive,
    })
    .returning({ id: customers.id });
  // A billing address can also be the only site. Keep it as one property.
  const sites = new Map<string, typeof properties.$inferInsert>();
  for (const s of [...a.sites, a.billingAddress]) {
    if (!s?.address1) continue;
    const key = street(s);
    const prev = sites.get(key);
    sites.set(key, {
      customerId: c.id,
      address1: s.address1,
      address2: s.address2,
      city: s.city,
      state: s.state,
      country: s.country,
      postalCode: s.postalCode,
      isBilling: s === a.billingAddress,
      label: 'name' in s ? (s.name as string | null) : prev?.label,
    });
  }
  if (sites.size) await tx.insert(properties).values([...sites.values()]);
  const people = a.contacts
    .filter((p) => p.isActive)
    .map((p, i) => ({
      customerId: c.id,
      name: [p.firstName, p.lastName].filter(Boolean).join(' ') || p.company || a.accountName,
      email: p.email,
      phone: p.phone,
      mobile: p.mobile,
      role: p.title,
      isPrimary: i === 0,
    }));
  if (people.length) await tx.insert(contacts).values(people);
  return c.id;
}

/** Caller supplies a single transaction and an authorized, immutable snapshot. No outbound actions. */
export async function reconcileAccounts(
  tx: Tx,
  rows: Row[],
  dryRun: boolean,
): Promise<Map<string, string | null>> {
  const links = new Map<string, string | null>();
  if (!rows.length) return links;
  const input = new Map<string, Account>();
  for (const r of rows) {
    const parsed = account.safeParse(r.data);
    if (!parsed.success || r.kind !== 'account' || parsed.data.accountNumber !== r.key || input.has(r.key)) {
      throw conflict('Invalid or duplicate D-Tools account.');
    }
    input.set(r.key, parsed.data);
  }
  // Numbers are not unique in the CRM schema. Serialize the identity check with inserts,
  // edits, merges and contact/site moves, including when a preview is followed by a later commit.
  await tx.execute(sql`LOCK TABLE core.customers, core.contacts, core.properties IN SHARE ROW EXCLUSIVE MODE`);
  const roster = await tx
    .select({
      id: customers.id,
      name: customers.displayName,
      email: customers.email,
      secondary: customers.secondaryEmail,
      phone: customers.phone,
      mobile: customers.mobile,
      number: customers.number,
      source: customers.source,
      dtoolsId: customers.dtoolsId,
      merged: customers.mergedIntoId,
      removed: customers.removedAt,
    })
    .from(customers);
  const people = await tx
    .select({ id: contacts.customerId, email: contacts.email, phone: contacts.phone, mobile: contacts.mobile })
    .from(contacts);
  const sites = await tx
    .select({
      id: properties.customerId,
      address1: properties.address1,
      address2: properties.address2,
      city: properties.city,
      state: properties.state,
      postalCode: properties.postalCode,
      country: properties.country,
    })
    .from(properties);
  const merged = new Map(roster.map((c) => [c.id, c.merged]));
  const keys = new Map<string, Set<string>>();
  const remember = (id: string, values: string[]) => {
    const owner = merged.get(id) || id;
    for (const v of values.filter(Boolean)) {
      if (!keys.has(v)) keys.set(v, new Set());
      keys.get(v)!.add(owner);
    }
  };
  for (const c of roster) remember(c.id, [norm(c.name), email(c.secondary), ...tokens(c)]);
  for (const p of people) remember(p.id, tokens(p));
  for (const s of sites) remember(s.id, [street(s)]);
  for (const [n, a] of input) {
    const owners = roster.filter((c) => c.number === n);
    const c = a.customerId ? roster.find((v) => v.id === a.customerId) : owners[0];
    const identifiers = identityKeys(a);
    if (owners.length > 1 || !norm(a.accountName)) fail(n);
    if (a.status === 'new') {
      if (a.customerId || a.crmNumber || !tokens(a).length) fail(n);
      if (
        c &&
        (c.removed ||
          c.merged ||
          c.source !== 'dtools' ||
          c.dtoolsId ||
          norm(c.name) !== norm(a.accountName) ||
          !tokens(a).some((v) => tokens(c).includes(v)))
      )
        fail(n);
      if (identifiers.some((k) => [...(keys.get(k) || [])].some((id) => id !== c?.id))) fail(n);
      const id = c?.id ?? (dryRun ? null : await create(tx, a));
      remember(id || n, identifiers);
      links.set(n, id);
      continue;
    }
    if (!a.customerId || !c || c.removed || c.merged || norm(c.name) !== norm(a.accountName)) fail(n);
    if (a.crmNumber === n) {
      if (c.number !== n || owners[0]?.id !== c.id) fail(n);
    } else {
      const mail = !!email(a.email) && email(a.email) === email(c.email);
      const tel = [phone(a.phone), phone(a.mobile)].some(
        (p) => !!p && [phone(c.phone), phone(c.mobile)].includes(p),
      );
      const site = identifiers.some((v) => v.includes('|') && keys.get(v)?.has(c.id));
      if (
        (!mail && !(tel && site)) ||
        (a.email && c.email && !mail) ||
        ((a.phone || a.mobile) && (c.phone || c.mobile) && !tel)
      )
        fail(n);
      if (a.crmNumber) {
        // Source aliases keep their own archive keys. Never renumber the canonical CRM row.
        if (
          !mail ||
          !tel ||
          !site ||
          c.number !== a.crmNumber ||
          input.get(a.crmNumber)?.customerId !== c.id ||
          (owners.length && owners[0].merged !== c.id)
        )
          fail(n);
      } else {
        if (
          c.source !== 'manual' ||
          c.dtoolsId ||
          (c.number && c.number !== n) ||
          (owners.length && owners[0].id !== c.id) ||
          identifiers.some((k) => [...(keys.get(k) || [])].some((id) => id !== c.id))
        )
          fail(n);
        if (!c.number && !dryRun)
          await tx.update(customers).set({ number: n, updatedAt: new Date() }).where(eq(customers.id, c.id));
        c.number = n;
      }
    }
    links.set(n, c.id);
  }
  return links;
}
