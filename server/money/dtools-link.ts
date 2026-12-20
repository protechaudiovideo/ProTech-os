import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { customers, products } from '@shared/schema';
import { hasScope } from '../access/middleware';
import { upsertProduct } from '../crm/dtools-sync';
import type { Db } from '../db';
import { dtools, type DtProduct, PAGE_SIZE } from '../integrations/dtools';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden } from '../lib/http';
import { seal, unseal } from '../lib/seal';
import { registerTool } from '../platform/mcp';
import { directoryDigests } from './dtools-manifest';

const ids = z
  .array(z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/))
  .min(1)
  .max(10);
const input = z.strictObject({
  clients: ids,
  products: ids,
  preview: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
const key = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
type ProductIdentity = Pick<DtProduct, 'brand' | 'model' | 'partNumber' | 'name' | 'upcBarcode'>;
function match(a: ProductIdentity, b: ProductIdentity) {
  const same = (field: keyof ProductIdentity) => !!key(a[field]) && key(a[field]) === key(b[field]);
  if (same('upcBarcode') && key(a.upcBarcode).length >= 8 && !/^0+$/.test(key(a.upcBarcode))) return true;
  return (
    (same('brand') && (same('partNumber') || same('model') || (same('name') && !a.model && !a.partNumber))) ||
    (!a.brand && !b.brand && same('name') && same('model'))
  );
}
async function findProducts(wanted: string[]) {
  const out = new Map<string, DtProduct>();
  for (let page = 1; page <= 50; page++) {
    const { items } = await dtools.products(page);
    for (const item of items)
      if (wanted.includes(item.id)) {
        if (out.has(item.id)) throw conflict('Product appears twice in the source.');
        out.set(item.id, item);
      }
    if (items.length < PAGE_SIZE) break;
  }
  if (out.size !== wanted.length) throw conflict('The source catalog changed.');
  return wanted.map((k) => out.get(k)!);
}

// Verify externally before locking. Apply only if the exact same action plan was previewed.
export async function linkDirectory(db: Db, args: z.infer<typeof input>) {
  for (const k of ['clients', 'products'] as const) {
    if (sha256([...args[k]].sort().join('\n')) !== directoryDigests[k]) throw badRequest('Unknown source IDs.');
  }
  const clients: { id: string; number: string; name: string }[] = [];
  for (const id of args.clients) {
    const c = await dtools.client(id);
    if (c.id !== id || !c.number || !key(c.name)) throw conflict('Source identity unavailable.');
    clients.push({ id, number: c.number.trim(), name: key(c.name) });
  }
  const incoming = await findProducts(args.products);
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`lock table core.customers, core.products, core.dtools_product_sources in share row exclusive mode`,
    );
    const people = await tx
      .select({
        id: customers.id,
        number: customers.number,
        name: customers.displayName,
        sourceId: customers.dtoolsId,
        merged: customers.mergedIntoId,
        removed: customers.removedAt,
      })
      .from(customers);
    const links = (
      await tx.execute(sql`select customer_id,source_key from core.dtools_archive where kind='account'`)
    ).rows;
    const targets = clients.map((c) => {
      const matches = people.filter((r) => r.number === c.number);
      const row = matches[0];
      if (
        matches.length !== 1 ||
        row.removed ||
        row.merged ||
        key(row.name) !== c.name ||
        (row.sourceId && row.sourceId !== c.id) ||
        !links.some((l) => l.source_key === c.number && l.customer_id === row.id) ||
        people.some((p) => p.sourceId === c.id && p.id !== row.id)
      )
        throw conflict('Archived CRM link changed for ' + c.number);
      return { id: row.id, number: c.number, sourceId: c.id, action: row.sourceId ? 'verified' : 'link' };
    });
    if (new Set(targets.map((t) => t.id)).size !== targets.length) throw conflict('Ambiguous account.');
    const catalog = await tx
      .select({
        id: products.id,
        name: products.name,
        brand: products.brand,
        partNumber: products.partNumber,
        model: products.model,
        upcBarcode: products.upc,
        sourceId: products.dtoolsId,
      })
      .from(products);
    const aliases = (await tx.execute(sql`select source_id,product_id,sealed from core.dtools_product_sources`))
      .rows;
    const plans = incoming.map((p, index) => {
      const alias = aliases.find((r) => r.source_id === p.id);
      const existing = catalog.find((q) => q.sourceId === p.id || q.id === alias?.product_id);
      if (alias && (!existing || unseal<DtProduct | null>(String(alias.sealed), null)?.id !== p.id))
        throw conflict('Product link verification failed.');
      const matches = catalog.filter((q) => match(p, q));
      const duplicate = incoming.some((q, i) => index !== i && match(p, q));
      const action = existing
        ? 'verified'
        : duplicate || matches.length > 1 || !(p.name || p.model || p.partNumber)
          ? 'review'
          : matches.length
            ? 'alias'
            : 'create';
      return {
        source: p.id,
        brand: p.brand,
        model: p.model,
        name: p.name?.slice(0, 100),
        part: p.partNumber,
        active: p.isActive,
        discontinued: p.isDiscontinued,
        laborSeconds: p.laborItems?.map((l) => l.time),
        action,
        id: existing?.id ?? matches[0]?.id ?? null,
        matches: matches.map((m) => ({ id: m.id, model: m.model, brand: m.brand, part: m.partNumber })),
      };
    });
    const preview = sha256(JSON.stringify([targets, plans, incoming.map((p) => p.modifiedDate)]));
    const changes = targets.filter((t) => t.action === 'link');
    const verified = !changes.length && plans.every((p) => p.action === 'verified');
    if (verified || !args.preview) return { preview, targets, plans, verified, written: 0 };
    if (args.preview !== preview || plans.some((p) => p.action === 'review'))
      throw conflict('Preview changed or needs review.');
    for (const target of changes)
      await tx
        .update(customers)
        .set({ dtoolsId: target.sourceId, dtoolsSyncedAt: new Date() })
        .where(eq(customers.id, target.id));
    let written = changes.length;
    for (const [i, plan] of plans.entries()) {
      if (plan.action === 'verified') continue;
      if (plan.action === 'create')
        await upsertProduct(tx, incoming[i], { productsCreated: 0, productsUpdated: 0 });
      else
        await tx.execute(
          sql`insert into core.dtools_product_sources(source_id,product_id,sealed) values(${plan.source},${plan.id},${seal(incoming[i])})`,
        );
      written++;
    }
    return { preview, targets, plans, verified: false, written };
  });
}
registerTool({
  name: 'balances_dtools_link',
  module: 'balances',
  access: 'write',
  strictInput: true,
  description:
    'Admin only. Reconcile the approved D-Tools account and catalog exceptions. Without preview returns proposed links. Supply the same preview digest to apply. Never changes existing prices or billing.',
  input: input.shape,
  handler: async (args, { db, principal: p }) => {
    if (
      !p.isAdmin ||
      !hasScope(p, 'crm', 'manage') ||
      !hasScope(p, 'proposals', 'manage') ||
      !hasScope(p, 'balances', 'manage')
    )
      throw forbidden('Administrator access required.');
    return linkDirectory(db, args);
  },
});
