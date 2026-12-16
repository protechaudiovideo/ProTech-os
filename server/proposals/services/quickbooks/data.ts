import { z } from 'zod';
import type { AppContext } from '../../context';
import { providerError } from '../../http/errors';
import { getAccessToken, getConnectionRow, markAttention, markHealthy } from './connection';
import { QBO_ENTITIES, QBO_MAX_PAGE, QBO_MINOR_VERSION, QBO_PAGE_SIZE, QBO_SANDBOX_API_BASE, type QboEntity } from './constants';
import { extractFault, QboHttpError, qboRequest } from './http';

export const qboDataRequestSchema = z.object({
  entity: z.enum(QBO_ENTITIES),
  page: z.int().min(1).max(QBO_MAX_PAGE),
});

export interface QboCustomerRow {
  id: string;
  name: string;
  company: string;
  contact: string;
  email: string;
  phone: string;
  status: 'Active' | 'Inactive';
  balanceCents: number | null;
  currency: string | null;
}
export interface QboItemRow {
  id: string;
  name: string;
  detail: string;
  type: string;
  sku: string;
  status: 'Active' | 'Inactive';
  unitPriceCents: number | null;
}
export interface QboInvoiceRow {
  id: string;
  number: string;
  customer: string;
  status: 'Paid' | 'Open' | 'Overdue' | 'Zero total' | 'Unknown';
  txnDate: string;
  dueDate: string;
  totalCents: number | null;
  balanceCents: number | null;
  currency: string | null;
}

export type QboPreviewRow = QboCustomerRow | QboItemRow | QboInvoiceRow;

export interface QboPreviewPage {
  entity: QboEntity;
  page: number;
  pageSize: number;
  rows: QboPreviewRow[];
  hasMore: boolean;
  fetchedAt: string;
  realmId: string;
  companyName: string;
  environment: 'sandbox';
  note: string;
}

/** The ONLY query text Fieldline sends: entity from a fixed allowlist, integer pagination. */
export function buildPreviewQuery(entity: QboEntity, page: number): string {
  if (!(QBO_ENTITIES as readonly string[]).includes(entity)) throw new Error('entity not allowlisted');
  if (!Number.isInteger(page) || page < 1 || page > QBO_MAX_PAGE) throw new Error('page out of range');
  return `SELECT * FROM ${entity} STARTPOSITION ${(page - 1) * QBO_PAGE_SIZE + 1} MAXRESULTS ${QBO_PAGE_SIZE}`;
}

function str(v: unknown, max = 180): string {
  return typeof v === 'string' ? v.slice(0, max) : typeof v === 'number' ? String(v) : '';
}

/** Converts a QuickBooks decimal amount to integer cents; null when absent or not a finite number. */
export function amountToCents(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) return null;
  const cents = Math.round(n * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

function ref(v: unknown): { value: string; name: string } {
  const r = (v ?? {}) as { value?: unknown; name?: unknown };
  return { value: str(r.value, 20), name: str(r.name) };
}

function dateOnly(v: unknown): string {
  const s = str(v, 30);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '';
}

export function mapCustomer(c: Record<string, unknown>): QboCustomerRow {
  const given = [str(c.GivenName), str(c.FamilyName)].filter(Boolean).join(' ');
  return {
    id: str(c.Id, 40),
    name: str(c.DisplayName) || str(c.CompanyName) || given || '(unnamed)',
    company: str(c.CompanyName),
    contact: given,
    email: str((c.PrimaryEmailAddr as { Address?: unknown } | undefined)?.Address, 254),
    phone: str((c.PrimaryPhone as { FreeFormNumber?: unknown } | undefined)?.FreeFormNumber, 40),
    status: c.Active === false ? 'Inactive' : 'Active',
    balanceCents: amountToCents(c.Balance),
    currency: ref(c.CurrencyRef).value || null,
  };
}

export function mapItem(i: Record<string, unknown>): QboItemRow {
  return {
    id: str(i.Id, 40),
    name: str(i.Name) || str(i.FullyQualifiedName) || '(unnamed)',
    detail: str(i.Description, 500) || str(i.PurchaseDesc, 500),
    type: str(i.Type, 40),
    sku: str(i.Sku, 80),
    status: i.Active === false ? 'Inactive' : 'Active',
    unitPriceCents: amountToCents(i.UnitPrice),
  };
}

/** Status is derived conservatively: a zero-total invoice is never labeled Paid. */
export function mapInvoice(inv: Record<string, unknown>, today: string): QboInvoiceRow {
  const total = amountToCents(inv.TotalAmt);
  const balance = amountToCents(inv.Balance);
  const due = dateOnly(inv.DueDate);
  let status: QboInvoiceRow['status'] = 'Unknown';
  if (total === 0) status = 'Zero total';
  else if (total !== null && balance === 0) status = 'Paid';
  else if (balance !== null && balance > 0) status = due && due < today ? 'Overdue' : 'Open';
  return {
    id: str(inv.Id, 40),
    number: str(inv.DocNumber, 40),
    customer: ref(inv.CustomerRef).name,
    status,
    txnDate: dateOnly(inv.TxnDate),
    dueDate: due,
    totalCents: total,
    balanceCents: balance,
    currency: ref(inv.CurrencyRef).value || null,
  };
}

/** Read-only, allowlisted preview of sandbox Customers, Items or Invoices. Performs no accounting writes. */
export async function readPreview(ctx: AppContext, tenantId: string, entity: QboEntity, page: number, today: string): Promise<QboPreviewPage> {
  const query = buildPreviewQuery(entity, page);
  const { accessToken, realmId } = await getAccessToken(ctx, tenantId);
  const url = `${QBO_SANDBOX_API_BASE}/v3/company/${realmId}/query?query=${encodeURIComponent(query)}&minorversion=${QBO_MINOR_VERSION}`;
  let res;
  try {
    res = await qboRequest(ctx, url, { method: 'GET', headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } });
  } catch (e) {
    ctx.log.warn('qbo.query_failed', { entity, kind: e instanceof QboHttpError ? e.kind : 'unknown' });
    const kind = e instanceof QboHttpError ? e.kind : 'network';
    throw providerError(
      kind === 'timeout' ? 'QuickBooks did not respond in time. Try again.' : kind === 'redirect' ? 'QuickBooks answered with an unexpected redirect; nothing was read.' : 'QuickBooks could not be reached. Try again.',
      'qbo_unavailable',
      502,
      true,
    );
  }
  const fault = extractFault(res.json);
  if (res.status === 401 || res.status === 403 || fault?.type === 'AuthenticationFault' || fault?.type === 'AuthorizationFault') {
    await markAttention(ctx, tenantId, 'authorization_failed');
    ctx.log.warn('qbo.query_unauthorized', { entity, status: res.status, intuitTid: res.intuitTid });
    throw providerError('QuickBooks refused the saved authorization for this company. Reconnect QuickBooks.', 'qbo_reconnect_required', 409, false);
  }
  if (fault || res.status < 200 || res.status >= 300) {
    ctx.log.warn('qbo.query_fault', { entity, status: res.status, faultType: fault?.type, faultCode: fault?.code, intuitTid: res.intuitTid });
    throw providerError(
      `QuickBooks returned an error for the ${entity} preview${fault?.type ? ` (${fault.type}${fault.code ? ` ${fault.code}` : ''})` : res.status ? ` (HTTP ${res.status})` : ''}. No data is shown rather than an empty list.`,
      'qbo_fault',
      502,
      true,
    );
  }
  const qr = (res.json as { QueryResponse?: Record<string, unknown> } | null)?.QueryResponse;
  if (!qr || typeof qr !== 'object') {
    ctx.log.warn('qbo.query_invalid_response', { entity, intuitTid: res.intuitTid });
    throw providerError('QuickBooks returned a response Fieldline could not read. No data is shown.', 'qbo_invalid_response', 502, true);
  }
  const raw = Array.isArray(qr[entity]) ? (qr[entity] as Record<string, unknown>[]) : [];
  const rows: QboPreviewRow[] =
    entity === 'Customer' ? raw.map(mapCustomer) : entity === 'Item' ? raw.map(mapItem) : raw.map((r) => mapInvoice(r, today));
  await markHealthy(ctx, tenantId);
  const row = await getConnectionRow(ctx, tenantId);
  return {
    entity,
    page,
    pageSize: QBO_PAGE_SIZE,
    rows,
    hasMore: raw.length >= QBO_PAGE_SIZE && page < QBO_MAX_PAGE,
    fetchedAt: ctx.clock.now().toISOString(),
    realmId,
    companyName: row?.company_name ?? '',
    environment: 'sandbox',
    note: 'Read-only sandbox preview. These records are not imported into Fieldline clients or catalog.',
  };
}
