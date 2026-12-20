// Read-only client billing history. core.qbo_invoices has customer names, but no
// CustomerRef or realm, so it is not safe to use for client document ownership.
import { createHash } from 'node:crypto';
import type { Router, Request } from 'express';
import { and, eq } from 'drizzle-orm';
import { seesFinances } from '@shared/money';
import { accountingLinks, customers, properties } from '@shared/schema';
import { currentPrincipal, requireModule } from '../access/middleware';
import { qboClient, QboError, qstr, type QboClient } from '../accounting/client';
import type { QboCustomer } from '../accounting/customers';
import type { Db } from '../db';
import { forbidden, HttpError, notFound, uuidParam } from '../lib/http';
import { QBO_MINOR_VERSION, QboAuthError, qboApiBase, qboAuth, qboFetch, qboMissing } from '../money/qbo';
import { normAddress, normEmail, normName, normPhone } from './matching';
import { visibleCustomer } from './visible';

type Address = { Line1?: string; Line2?: string; PostalCode?: string };
type Customer = QboCustomer & { BillAddr?: Address; ShipAddr?: Address };
type ClientIdentity = { names: string[]; emails: string[]; phones: string[]; sites: string[] };
type Invoice = {
  Id: string; DocNumber?: string; TxnDate?: string; DueDate?: string; TotalAmt: number;
  Balance: number; CurrencyRef?: { value?: string }; CustomerRef?: { value: string };
};

const path = '/customers/:id/quickbooks-invoices';
const validId = (s: string) => /^\d{1,32}$/.test(s);
const accountKey = (realm: string, owner: string) =>
  createHash('sha256').update([qboApiBase(), realm, owner].join('/')).digest('hex').slice(0, 24);

async function checkAccess(req: Request, db: Db) {
  const p = currentPrincipal(req);
  if (p.via !== 'session' || !seesFinances(p)) throw forbidden('Invoices are office only.');
  const id = uuidParam.parse(req.params.id);
  const [client] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, id), visibleCustomer()));
  if (!client) throw notFound();
  return id;
}

function siteKey(line1?: string, line2?: string | null, zip?: string | null) {
  const street = normAddress([line1, line2].filter(Boolean).join(' '));
  return street && /^\d{5}(-\d{4})?$/.test(zip ?? '') ? street + ' ' + zip!.slice(0, 5) : null;
}

async function localDirectory(db: Db) {
  const rows = await db.select({
    id: customers.id, name: customers.displayName, company: customers.companyName, email: customers.email,
    secondary: customers.secondaryEmail, phone: customers.phone, mobile: customers.mobile,
    street: properties.address1, unit: properties.address2, zip: properties.postalCode,
  }).from(customers).leftJoin(properties, eq(properties.customerId, customers.id)).where(visibleCustomer());
  const clients = new Map<string, ClientIdentity>();
  for (const row of rows) {
    const client: ClientIdentity = clients.get(row.id) ?? {
      names: [row.name, row.company].map(normName).filter((v): v is string => !!v),
      emails: [row.email, row.secondary].map(normEmail).filter((v): v is string => !!v),
      phones: [row.phone, row.mobile].map(normPhone).filter((v): v is string => v?.length === 10),
      sites: [],
    };
    const site = siteKey(row.street ?? undefined, row.unit, row.zip);
    if (site) client.sites.push(site);
    clients.set(row.id, client);
  }
  return clients;
}

async function customerScope(db: Db, clientId: string) {
  if (qboMissing().length) return { state: 'not_connected' } as const;
  const api = await qboClient(db);
  if (!api) return { state: 'not_connected' } as const;
  return resolveCustomer(await customerDirectory(db, api), clientId);
}

async function customerDirectory(db: Db, api: QboClient) {
  const [directory, links, records] = await Promise.all([
    localDirectory(db),
    db.select().from(accountingLinks).where(and(eq(accountingLinks.localType, 'customer'), eq(accountingLinks.qboType, 'Customer'))),
    // Include inactive customers and jobs. QBO silently excludes these by default.
    api.query<Customer>('Customer', 'Active IN (true, false)'),
  ]);
  return { api, directory, links, records };
}

function resolveCustomer({ api, directory, links, records }: Awaited<ReturnType<typeof customerDirectory>>, clientId: string) {
  const local = directory.get(clientId);
  if (!local) throw notFound();
  const link = links.find(l => l.localId === clientId);
  const roots = records.filter(c => !c.ParentRef && !c.Job);
  function matches(c: Customer, target: ClientIdentity) {
    const name = [c.DisplayName, c.CompanyName, [c.GivenName, c.FamilyName].join(' ')].map(normName)
      .some(n => n && target.names.includes(n));
    if (!name) return false;
    const email = normEmail(c.PrimaryEmailAddr?.Address);
    const phone = [c.PrimaryPhone, c.Mobile].map(p => normPhone(p?.FreeFormNumber)).some(n => n && target.phones.includes(n));
    const address = [c.BillAddr, c.ShipAddr].some(a => {
      const site = siteKey(a?.Line1, a?.Line2, a?.PostalCode);
      return site && target.sites.includes(site);
    });
    return phone || address || (!!email && target.emails.includes(email));
  }
  // Accounting links predate realm binding. Never trust a bare numeric ID
  // after a company reconnect, nor guess from a display name or email alone.
  const candidates = roots.filter(c => matches(c, local) && (!link || link.qboId === c.Id));
  if (!candidates.length) return { state: link ? 'ambiguous' : 'unmatched' } as const;
  const root = candidates[0]!;
  if (candidates.length !== 1 || (link && link.state !== 'active') ||
      [...directory].some(([id, other]) => id !== clientId && matches(root, other))) {
    return { state: 'ambiguous' } as const;
  }
  const ids = new Set([root.Id]);
  // QBO jobs may be nested and can arrive in any order.
  for (let size = 0; size !== ids.size;) {
    size = ids.size;
    for (const c of records) if (c.ParentRef && ids.has(c.ParentRef.value)) ids.add(c.Id);
  }
  if (links.some(l => l.localId !== clientId && ids.has(l.qboId)) || [...ids].some(id => !validId(id))) {
    return { state: 'ambiguous' } as const;
  }
  return { state: 'connected', api, ids, key: accountKey(api.realmId, root.Id) } as const;
}

async function readInvoices(api: QboClient, ids: Set<string>) {
  const index = new Map<string, Invoice>();
  const refs = [...ids];
  // Limit the query URL size. qboClient pages through each result with STARTPOSITION.
  for (let start = 0; start < refs.length; start += 25) {
    const group = refs.slice(start, start + 25);
    const filter = group.length === 1 ? '= ' + qstr(group[0]!) : 'IN (' + group.map(qstr).join(',') + ')';
    const invoices = await api.query<Invoice>('Invoice', 'CustomerRef ' + filter);
    for (const invoice of invoices) {
      if (!validId(invoice.Id) || !ids.has(invoice.CustomerRef?.value ?? '') ||
          !Number.isFinite(invoice.TotalAmt) || !Number.isFinite(invoice.Balance)) throw new Error('Unexpected invoice');
      index.set(invoice.Id, invoice);
    }
  }
  return [...index.values()];
}

async function listInvoices(api: QboClient, ids: Set<string>, customerId: string, key: string) {
  const invoices = await readInvoices(api, ids);
  return invoices.map(i => ({
    id: i.Id, number: i.DocNumber || i.Id, date: i.TxnDate ?? null, dueDate: i.DueDate ?? null,
    totalCents: Math.round(i.TotalAmt * 100), balanceCents: Math.round(i.Balance * 100),
    currency: i.CurrencyRef?.value || 'USD',
    pdfUrl: '/api/crm' + path.replace(':id', customerId) + '/' + i.Id + '/pdf?account=' + key,
  })).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.id.localeCompare(a.id, 'en', { numeric: true }));
}

// Photos only needs a client-level work history signal. Reuse the same ownership
// checks as the office invoice view, including inactive customers and nested jobs.
// Keep only local IDs between searches/pages. Never cache PDF access or documents.
type WorkHistory = { invoiced: string[]; ambiguous: string[] };
const recentHistory = new WeakMap<Db, { key: string; until: number; result: Promise<WorkHistory> }>();

async function readWorkHistory(db: Db, api: QboClient, clients: string[]): Promise<WorkHistory> {
  const source = await customerDirectory(db, api);
  const owners = new Map<string, string>();
  const ambiguous: string[] = [];
  for (const client of clients) {
    if (!source.directory.has(client)) { ambiguous.push(client); continue; }
    const match = resolveCustomer(source, client);
    if (match.state === 'ambiguous') ambiguous.push(client);
    if (match.state === 'connected') for (const ref of match.ids) owners.set(ref, client);
  }
  const invoiced = new Set<string>();
  for (const invoice of await readInvoices(api, new Set(owners.keys()))) {
    // Paid invoices count, as do open invoices. Voided invoices have zero total.
    if (invoice.TotalAmt > 0) invoiced.add(owners.get(invoice.CustomerRef!.value)!);
  }
  return { invoiced: [...invoiced], ambiguous };
}

export async function clientWorkHistory(db: Db, clients: string[]) {
  if (!clients.length) return { invoiced: [], ambiguous: [], available: true };
  const unavailable = { invoiced: [] as string[], ambiguous: [] as string[], available: false };
  try {
    const api = qboMissing().length ? null : await qboClient(db);
    if (!api) return unavailable;
    const key = accountKey(api.realmId, clients.join(','));
    let entry = recentHistory.get(db);
    if (!entry || entry.key !== key || entry.until < Date.now()) {
      entry = { key, until: Date.now() + 5 * 60_000, result: readWorkHistory(db, api, clients) };
      recentHistory.set(db, entry);
    }
    return { ...await entry.result, available: true };
  } catch {
    recentHistory.delete(db);
    // A failed lookup cannot establish that a client only had a consultation.
    throw new HttpError(503, 'Could not verify QuickBooks history. Please try again or use Clients.');
  }
}

async function readPdf(db: Db, realm: string, id: string) {
  for (const force of [false, true]) {
    const auth = await qboAuth(db, { force });
    if (!auth || auth.realmId !== realm) throw notFound();
    const pdf = await qboFetch(qboApiBase() + '/v3/company/' + encodeURIComponent(realm) + '/invoice/' + id + '/pdf?minorversion=' + QBO_MINOR_VERSION, {
      method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer ' + auth.token, Accept: 'application/pdf' },
    });
    if (pdf.status === 401 && !force) continue;
    if (pdf.status === 404) throw notFound();
    if (!pdf.ok || !/^application\/pdf\b/i.test(pdf.headers.get('content-type') ?? '')) break;
    const bytes = Buffer.from(await pdf.arrayBuffer());
    if (bytes.subarray(0, 5).toString() === '%PDF-') return bytes;
    break;
  }
  throw new Error('Invalid QuickBooks PDF');
}

export function registerClientInvoices(r: Router, db: Db) {
  const view = requireModule('crm', 'view');
  r.get(path, view, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const id = await checkAccess(req, db);
    try {
      const scope = await customerScope(db, id);
      const invoices = scope.state === 'connected' ? await listInvoices(scope.api, scope.ids, id, scope.key) : [];
      res.json({ state: scope.state, invoices });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      res.json({ state: err instanceof QboAuthError && err.reconnect ? 'not_connected' : 'unavailable', invoices: [] });
    }
  });

  r.get(path + '/:invoiceId/pdf', view, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const id = await checkAccess(req, db);
    const invoiceId = req.params.invoiceId;
    if (typeof invoiceId !== 'string' || !validId(invoiceId)) throw notFound();
    try {
      const scope = await customerScope(db, id);
      if (scope.state !== 'connected' || req.query.account !== scope.key) throw notFound();
      const invoice = await scope.api.get<Invoice>('Invoice', invoiceId);
      if (invoice?.Id !== invoiceId || !scope.ids.has(invoice.CustomerRef?.value ?? '')) throw notFound();
      const pdf = await readPdf(db, scope.api.realmId, invoiceId);
      res.set('X-Content-Type-Options', 'nosniff').set('Content-Disposition', 'inline; filename="Invoice-' + invoiceId + '.pdf"')
        .type('application/pdf').send(pdf);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (err instanceof QboError && err.kind === 'not_found') throw notFound();
      throw new HttpError(502, 'Could not open this QuickBooks invoice. Try again later.', 'invoice_unavailable');
    }
  });
}
