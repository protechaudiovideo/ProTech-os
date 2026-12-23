import { createHash } from 'node:crypto';
import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db';
import { currentPrincipal, hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { ledger, staffLedger } from './agent-views';
import { auditLog } from '@shared/schema';
import { badRequest, conflict, forbidden, parseBody } from '../lib/http';
import { seal, unseal, sealingConfigured } from '../lib/seal';
import { registerTool } from '../platform/mcp';
import { reconcileAccounts } from './dtools-accounts';
import { approvedDigest } from './dtools-manifest';
import { verifyInput, verifyCoverage } from './dtools-verify';

const money = ['invoice', 'transaction', 'deposit', 'settlement'] as const;
const kinds = [...money, 'account', 'call', 'order'] as const;
const record = z.strictObject({
  kind: z.enum(kinds),
  key: z.string().min(1),
  data: z.record(z.string(), z.unknown()),
});
type Entry = z.infer<typeof record>;
const bundle = z.strictObject({ snapshot: z.string().max(900000), dryRun: z.boolean() });
const query = z.strictObject({
  kind: z.enum(kinds),
  search: z.string().trim().max(150).optional(),
  offset: z.coerce.number().int().min(0).max(100000).optional(),
});
const admin = (p: Principal) => p.via !== 'device' && p.isAdmin && hasScope(p, 'crm', 'manage') && hasScope(p, 'balances', 'manage');
const id = (entry: Entry) => entry.kind + '/' + entry.key;

async function read(db: Pick<Db, 'execute'>, kind?: Entry['kind']) {
  const rows = (
    await db.execute(
      sql`select kind,source_key,customer_id,sealed from core.dtools_archive ${kind ? sql`where kind=${kind}` : sql``}`,
    )
  ).rows;
  return rows.map((row) => {
    const entry = unseal<Entry | null>(String(row.sealed), null);
    if (!entry || row.kind !== entry.kind || row.source_key !== entry.key)
      throw conflict('Archive validation failed.');
    return { entry, customer: row.customer_id };
  });
}

async function transfer(db: Db, p: Principal, input: z.infer<typeof bundle>) {
  if (createHash('sha256').update(input.snapshot).digest('hex') !== approvedDigest)
    throw badRequest('Unknown source snapshot.');
  if (!sealingConfigured()) throw conflict('Archive encryption is unavailable.');
  const entries = record.array().parse(JSON.parse(input.snapshot));
  const expected = new Map(entries.map((r) => [id(r), JSON.stringify(r)]));
  if (expected.size !== entries.length) throw conflict('Duplicate source key.');
  const counts: Record<string, number> = {};
  for (const r of entries) counts[r.kind] = (counts[r.kind] ?? 0) + 1;
  return db.transaction(async (tx) => {
    await tx.execute(sql`lock table core.dtools_archive in share row exclusive mode`);
    const existing = await read(tx);
    const accounts = entries.filter((r) => r.kind === 'account');
    const verified = (rows: typeof existing) => {
      const links = new Map(rows.filter((x) => x.entry.kind === 'account').map((x) => [x.entry.key, x.customer]));
      for (const { entry, customer } of rows) {
        const number = entry.data.accountNumber;
        if (
          expected.get(id(entry)) !== JSON.stringify(entry) ||
          (number &&
            (!customer ||
              links.get(String(number)) !== customer ||
              (entry.data.customerId && entry.data.customerId !== customer)))
        )
          throw conflict('Archive contents or customer link differ from source.');
      }
      if (
        rows.length !== expected.size ||
        new Set(links.values()).size !== new Set(accounts.map((r) => r.data.customerId ?? r.key)).size
      )
        throw conflict('Partial or inconsistent archive.');
      return rows.length;
    };
    const result = { digest: approvedDigest, counts, dryRun: input.dryRun, inserted: 0, verified: 0 };
    if (existing.length) return { ...result, verified: verified(existing) };
    const links = await reconcileAccounts(tx, accounts, input.dryRun);
    const values = entries.map((entry) => {
      const key = entry.data.accountNumber;
      const customer = key ? links.get(String(key)) : null;
      if (key && (customer === undefined || (!input.dryRun && !customer)))
        throw conflict('Unknown account reference.');
      return sql`(${entry.kind},${entry.key},${customer ?? null},${seal(entry)})`;
    });
    if (input.dryRun) return result;
    await tx.execute(
      sql`insert into core.dtools_archive(kind,source_key,customer_id,sealed) values ${sql.join(values, sql`,`)}`,
    );
    result.inserted = entries.length;
    result.verified = verified(await read(tx));
    await tx
      .insert(auditLog)
      .values({
        actorUserId: p.userId,
        actorKind: p.via === 'token' ? 'bot' : 'user',
        actorLabel: p.name,
        module: 'balances',
        action: 'dtools.reconcile',
        after: result,
      });
    return result;
  });
}

// Archive data is an untyped source snapshot. Never search private fields on behalf of an agent.
const display = new Set([
  'accountName', 'accountNumber', 'projectName', 'projectNumber', 'invoiceNumber', 'customerName', 'number',
  'supplier', 'orderNumber', 'callNumber', 'transactionType', 'type', 'status', 'date', 'dueDate', 'paidDate',
]);
const financialAmounts = new Set([
  'amountCents', 'paidCents', 'balanceCents', 'dueCents', 'totalCents', 'subtotalCents', 'taxCents', 'feeCents',
  'grossCents', 'netCents', 'depositCents', 'refundedCents', 'refundCents', 'settledCents', 'outstandingCents',
]);
function summary(entry: Entry): Entry {
  const data: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(entry.data)) {
    if ((display.has(key) || financialAmounts.has(key)) && typeof value === 'number' && Number.isSafeInteger(value)) data[key] = value;
    if (display.has(key) && typeof value === 'string' && value.length <= 180 && !/(?:@|\/\/|www\.|\/pay\/|[?\x00-\x1f])/i.test(value)) data[key] = value;
  }
  const key = /^[a-z0-9#][a-z0-9 ._#-]{0,80}$/i.test(entry.key) ? entry.key : '';
  return { kind: entry.kind, key, data };
}

async function archive(db: Db, p: Principal, args: z.infer<typeof query>, agent = p.via === 'token') {
  if (!(agent ? ledger(p) : staffLedger(p))) throw forbidden('Finance access required.');
  const allowed: readonly string[] = admin(p) ? kinds : money;
  if (!allowed.includes(args.kind)) throw forbidden('Administrator access required.');
  const counts = Object.fromEntries(allowed.map((k) => [k, 0]));
  for (const row of (await db.execute(sql`select kind,count(*) as n from core.dtools_archive group by kind`))
    .rows) {
    if (allowed.includes(String(row.kind))) counts[String(row.kind)] = Number(row.n);
  }
  const term = args.search?.toLowerCase();
  const all = (await read(db, args.kind))
    .map((x) => agent ? summary(x.entry) : x.entry)
    .filter((r) => !term || JSON.stringify(r).toLowerCase().includes(term))
    .sort(
      (a, b) =>
        String(b.data.date ?? '').localeCompare(String(a.data.date ?? '')) ||
        a.key.localeCompare(b.key, undefined, { numeric: true }),
    );
  const offset = args.offset ?? 0;
  return { counts, total: all.length, rows: all.slice(offset, offset + 25) };
}

registerTool({
  name: 'balances_dtools_archive',
  permitted: ledger,
  module: 'balances',
  access: 'read',
  description:
    'Search read-only D-Tools history by kind, reference or name with CRM and Balances access. Up to 25 summaries without private links, contact details or payment credentials. Historical amounts are separate from live billing. Account, service call and order summaries require an administrator with both write scopes.',
  input: query.shape,
  strictInput: true,
  handler: (args, ctx) => archive(ctx.db, ctx.principal, args, true),
});
registerTool({
  name: 'balances_dtools_verify',
  module: 'balances',
  access: 'read',
  description:
    'Admin only. Compare D-Tools source IDs or check archived file bytes. Follow nextOffset until null.',
  input: verifyInput.shape,
  strictInput: true,
  handler: (args, ctx) => {
    if (!admin(ctx.principal) || !hasScope(ctx.principal, 'proposals', 'manage'))
      throw forbidden('Administrator access required.');
    return verifyCoverage(ctx.db, args);
  },
});

export function archiveRoutes(db: Db) {
  const r = Router();
  // @mcp balances_dtools_archive
  r.get('/dtools-archive', async (req, res) => {
    const args = query.safeParse(req.query);
    if (!args.success) throw badRequest('Invalid archive filter.');
    res.set('Cache-Control', 'no-store').json(await archive(db, currentPrincipal(req), args.data));
  });
  // @mcp skip One approved private source snapshot only. Generic write-tool audit stores the full input.
  r.post('/dtools-archive/reconcile', async (req, res) => {
    const p = currentPrincipal(req);
    if (!admin(p)) throw forbidden('Administrator access required.');
    res.set('Cache-Control', 'no-store').json(await transfer(db, p, parseBody(bundle, req)));
  });
  return r;
}
