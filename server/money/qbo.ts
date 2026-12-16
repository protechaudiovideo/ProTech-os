// QuickBooks Online connection (plan 5.7; MNY-040..MNY-044, ACC-001..ACC-005). Off until QBO_CLIENT_ID and
// QBO_CLIENT_SECRET are set and an admin connects the company (OAuth, on the Invoices or Accounting page). Once
// connected, an hourly job reads invoices and payments into core.qbo_invoices and marks a milestone paid when the
// QuickBooks invoice with its invoice number has no balance left. This file never writes to QuickBooks: the
// accounting sync (server/accounting, behind its own "Send to QuickBooks" switch and OUTBOUND_ENABLED) does, using
// qboAuth() and qboFetch() from here. Tokens are sealed with DATA_ENCRYPTION_KEY; refreshes follow Intuit's OAuth 2.0
// flow (the refresh token rotates and the newest one is always stored) under a row lock so two refreshes never race.
// Tests hand in a fake fetch; nothing in tests reaches Intuit.
import { randomBytes } from 'node:crypto';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { invoiceMilestones, qboConnection, qboInvoices } from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { badRequest } from '../lib/http';
import { seal, sealingConfigured, unseal } from '../lib/seal';
import { recordPayment } from './approvals';

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (u, i) => fetch(u, { ...i, signal: AbortSignal.timeout(30_000) });
/** Tests hand in a fake. */
export function setQboFetch(f: FetchLike | null) {
  fetchImpl = f ?? ((u, i) => fetch(u, { ...i, signal: AbortSignal.timeout(30_000) }));
}
/** The fetch every QuickBooks call goes through (the accounting sync uses it too, so tests fake one thing). */
export const qboFetch: FetchLike = (u, i) => fetchImpl(u, i);

/** Current minor version of the Accounting API v3 (Intuit retired 1–74 in 2025). */
export const QBO_MINOR_VERSION = '75';

/** QuickBooks no longer accepts the saved authorization (revoked, expired after 100 days, or the app was removed). */
export class QboAuthError extends Error {
  constructor(message: string, public reconnect: boolean) {
    super(message);
  }
}

const AUTH_URL = 'https://appcenter.intuit.com/connect/oauth2';
const TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
export const qboApiBase = () => (env().QBO_ENVIRONMENT === 'sandbox' ? 'https://sandbox-quickbooks.api.intuit.com' : 'https://quickbooks.api.intuit.com');
const ID = 'default';

interface Tokens { payroll?: boolean; accessToken: string; refreshToken: string; accessExpiresAt: number }

export function qboMissing(): string[] {
  const e = env();
  const missing: string[] = [];
  if (!e.QBO_CLIENT_ID) missing.push('QBO_CLIENT_ID');
  if (!e.QBO_CLIENT_SECRET) missing.push('QBO_CLIENT_SECRET');
  if (!e.QBO_REDIRECT_URI && !e.APP_URL) missing.push('APP_URL (or QBO_REDIRECT_URI)');
  if (!sealingConfigured()) missing.push('DATA_ENCRYPTION_KEY');
  return missing;
}

const redirectUri = () => env().QBO_REDIRECT_URI ?? `${(env().APP_URL ?? '').replace(/\/$/, '')}/api/money/qbo/callback`;

async function connection(db: Db) {
  const [row] = await db.select().from(qboConnection).where(eq(qboConnection.id, ID));
  return row ?? null;
}

export async function qboStatus(db: Db) {
  const missing = qboMissing();
  const c = await connection(db);
  const connected = !missing.length && !!c?.sealedTokens && !c.disconnectedAt;
  return {
    state: missing.length ? 'needs_keys' as const : connected ? 'connected' as const : 'not_connected' as const,
    label: missing.length ? `Off — add ${missing.join(' and ')} in settings to turn on` : connected ? 'Connected' : 'Not connected — an admin connects the company',
    missing, realmId: connected ? c!.realmId : null, connectedAt: connected ? c!.connectedAt : null, sandbox: env().QBO_ENVIRONMENT === 'sandbox',
    lastSyncAt: c?.lastSyncAt ?? null, lastSyncStatus: c?.lastSyncStatus ?? null, lastSyncDetail: c?.lastSyncDetail ?? null,
    writes: false,
  };
}

/** Step 1: the Intuit sign-in link (admins). */
export async function qboConnectUrl(db: Db): Promise<string> {
  const missing = qboMissing();
  if (missing.length) throw badRequest(`QuickBooks is off: add ${missing.join(' and ')} first.`, 'not_configured');
  const payroll = env().QBO_PAYROLL_SCOPE === 'true';
  const state = (payroll ? 'ot.' : '') + randomBytes(24).toString('base64url');
  await db.insert(qboConnection).values({ id: ID, pendingState: state, updatedAt: new Date() })
    .onConflictDoUpdate({ target: qboConnection.id, set: { pendingState: state, updatedAt: new Date() } });
  const q = new URLSearchParams({ client_id: env().QBO_CLIENT_ID!, response_type: 'code', scope: payroll ? 'com.intuit.quickbooks.accounting payroll.compensation.read' : 'com.intuit.quickbooks.accounting', redirect_uri: redirectUri(), state });
  return `${AUTH_URL}?${q}`;
}

function basicAuth() {
  return `Basic ${Buffer.from(`${env().QBO_CLIENT_ID}:${env().QBO_CLIENT_SECRET}`).toString('base64')}`;
}

async function tokenCall(body: Record<string, string>): Promise<Tokens> {
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { Authorization: basicAuth(), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(body).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (data.error === 'invalid_grant') throw new QboAuthError('QuickBooks no longer accepts the saved sign-in. An admin connects QuickBooks again.', true);
  if (!res.ok || !data.access_token || !data.refresh_token) {
    if (body.grant_type === 'refresh_token' && (res.status === 400 || res.status === 401)) throw new QboAuthError(`QuickBooks refused the sign-in refresh (${res.status}). An admin connects QuickBooks again.`, true);
    throw badRequest(`QuickBooks refused the sign-in (${res.status}).`, 'qbo_auth');
  }
  return { accessToken: data.access_token, refreshToken: data.refresh_token, accessExpiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
}

/** Step 2: Intuit sends the admin back with a code (checked against the state we issued). */
export async function qboCallback(db: Db, q: { code?: string; state?: string; realmId?: string }, userId: string) {
  const c = await connection(db);
  if (!q.code || !q.state || !q.realmId || !c?.pendingState || q.state !== c.pendingState) throw badRequest('That QuickBooks sign-in link is not valid any more. Try Connect again.', 'qbo_state');
  const tokens = await tokenCall({ grant_type: 'authorization_code', code: q.code, redirect_uri: redirectUri() });
  if (q.state.startsWith('ot.') && env().QBO_PAYROLL_SCOPE === 'true') tokens.payroll = true;
  await db.update(qboConnection).set({
    realmId: q.realmId, sealedTokens: seal(tokens), pendingState: null, connectedAt: new Date(), connectedById: userId, disconnectedAt: null, updatedAt: new Date(),
  }).where(eq(qboConnection.id, ID));
}

/** Existing accounting-only authorizations cannot opt into employee time exports. */
export async function hasPayrollConnection(db: Db, realmId: string) {
  const row = await connection(db);
  if (!row?.sealedTokens || row.disconnectedAt || row.realmId !== realmId || qboMissing().length) return false;
  return unseal<Tokens | null>(row.sealedTokens, null)?.payroll === true;
}

export async function qboDisconnect(db: Db) {
  await db.update(qboConnection).set({ sealedTokens: null, disconnectedAt: new Date(), updatedAt: new Date() }).where(eq(qboConnection.id, ID));
}

/**
 * A usable access token for the connected company, refreshed within a minute of expiry (or when `force`, after
 * QuickBooks answered 401). The refresh runs under a row lock and re-reads the row first, so concurrent callers
 * reuse a token another caller just rotated instead of spending the refresh token twice. Null when not connected.
 */
export async function qboAuth(db: Db, opts: { force?: boolean } = {}): Promise<{ token: string; realmId: string } | null> {
  const c = await connection(db);
  if (!c?.sealedTokens || c.disconnectedAt || !c.realmId) return null;
  const t = unseal<Tokens | null>(c.sealedTokens, null);
  if (!t) throw new QboAuthError('The saved QuickBooks sign-in cannot be read with the current DATA_ENCRYPTION_KEY. An admin connects QuickBooks again.', true);
  if (!opts.force && t.accessExpiresAt - Date.now() >= 60_000) return { token: t.accessToken, realmId: c.realmId };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(qboConnection).where(eq(qboConnection.id, ID)).for('update');
    if (!row?.sealedTokens || row.disconnectedAt || !row.realmId) return null;
    const cur = unseal<Tokens | null>(row.sealedTokens, null);
    if (!cur) throw new QboAuthError('The saved QuickBooks sign-in cannot be read with the current DATA_ENCRYPTION_KEY. An admin connects QuickBooks again.', true);
    // Someone else refreshed while we waited for the lock.
    if (row.sealedTokens !== c.sealedTokens && cur.accessExpiresAt - Date.now() >= 60_000) return { token: cur.accessToken, realmId: row.realmId };
    const next = await tokenCall({ grant_type: 'refresh_token', refresh_token: cur.refreshToken });
    if (cur.payroll) next.payroll = true;
    await tx.update(qboConnection).set({ sealedTokens: seal(next), updatedAt: new Date() }).where(eq(qboConnection.id, ID));
    return { token: next.accessToken, realmId: row.realmId };
  });
}

const accessToken = (db: Db) => qboAuth(db);

async function query<T>(auth: { token: string; realmId: string }, entity: string, since: Date | null): Promise<T[]> {
  const where = since ? ` WHERE MetaData.LastUpdatedTime > '${since.toISOString()}'` : '';
  const out: T[] = [];
  for (let start = 1; start < 10_000; start += 500) {
    const sqlText = `SELECT * FROM ${entity}${where} STARTPOSITION ${start} MAXRESULTS 500`;
    const res = await fetchImpl(`${qboApiBase()}/v3/company/${encodeURIComponent(auth.realmId)}/query?query=${encodeURIComponent(sqlText)}&minorversion=${QBO_MINOR_VERSION}`, {
      method: 'GET', headers: { Authorization: `Bearer ${auth.token}`, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`QuickBooks answered ${res.status} for ${entity}.`);
    const data = (await res.json()) as { QueryResponse?: Record<string, T[]> };
    const page = data.QueryResponse?.[entity] ?? [];
    out.push(...page);
    if (page.length < 500) break;
  }
  return out;
}

interface QboInvoice { Id: string; DocNumber?: string; CustomerRef?: { name?: string }; TotalAmt?: number; Balance?: number; TxnDate?: string; DueDate?: string; MetaData?: { LastUpdatedTime?: string } }
interface QboPayment { Id: string; TxnDate?: string; Line?: Array<{ LinkedTxn?: Array<{ TxnId: string; TxnType: string }> }> }

const cents = (n: number | undefined) => Math.round((n ?? 0) * 100);

/** Reads invoices and payments changed since the last sync and marks matching milestones paid. Never writes to QuickBooks. */
export async function syncQbo(db: Db): Promise<{ status: 'off' | 'ok' | 'error'; invoices: number; paid: number; detail?: string }> {
  if (qboMissing().length) return { status: 'off', invoices: 0, paid: 0 };
  const c = await connection(db);
  let auth: Awaited<ReturnType<typeof accessToken>>;
  try {
    auth = await accessToken(db);
  } catch (err) {
    await db.update(qboConnection).set({ lastSyncAt: new Date(), lastSyncStatus: 'error', lastSyncDetail: (err as Error).message }).where(eq(qboConnection.id, ID));
    return { status: 'error', invoices: 0, paid: 0, detail: (err as Error).message };
  }
  if (!auth) return { status: 'off', invoices: 0, paid: 0 };
  try {
    const since = c?.lastSyncAt ? new Date(c.lastSyncAt.getTime() - 10 * 60_000) : null;
    const [invoices, payments] = await Promise.all([query<QboInvoice>(auth, 'Invoice', since), query<QboPayment>(auth, 'Payment', since)]);
    const lastPay = new Map<string, string>();
    for (const p of payments) for (const l of p.Line ?? []) for (const t of l.LinkedTxn ?? []) {
      if (t.TxnType === 'Invoice' && p.TxnDate && (!lastPay.get(t.TxnId) || lastPay.get(t.TxnId)! < p.TxnDate)) lastPay.set(t.TxnId, p.TxnDate);
    }
    for (const i of invoices) {
      const values = {
        docNumber: i.DocNumber ?? null, customerName: i.CustomerRef?.name ?? null, totalCents: cents(i.TotalAmt), balanceCents: cents(i.Balance),
        txnDate: i.TxnDate ?? null, dueDate: i.DueDate ?? null, lastPaymentDate: lastPay.get(i.Id) ?? null,
        qboUpdatedAt: i.MetaData?.LastUpdatedTime ? new Date(i.MetaData.LastUpdatedTime) : null, syncedAt: new Date(),
      };
      await db.insert(qboInvoices).values({ qboId: i.Id, ...values }).onConflictDoUpdate({ target: qboInvoices.qboId, set: values });
    }
    const paid = await matchPaidMilestones(db);
    await db.update(qboConnection).set({ lastSyncAt: new Date(), lastSyncStatus: 'ok', lastSyncDetail: `${invoices.length} invoices, ${payments.length} payments read; ${paid} milestone(s) marked paid.` }).where(eq(qboConnection.id, ID));
    return { status: 'ok', invoices: invoices.length, paid };
  } catch (err) {
    await db.update(qboConnection).set({ lastSyncAt: new Date(), lastSyncStatus: 'error', lastSyncDetail: (err as Error).message }).where(eq(qboConnection.id, ID));
    return { status: 'error', invoices: 0, paid: 0, detail: (err as Error).message };
  }
}

/** Invoiced milestones whose QuickBooks invoice (same number) has no balance left are paid. */
export async function matchPaidMilestones(db: Db): Promise<number> {
  const open = await db.select().from(invoiceMilestones)
    .where(and(isNull(invoiceMilestones.archivedAt), isNull(invoiceMilestones.paidAt), isNotNull(invoiceMilestones.invoiceNumber)));
  let n = 0;
  for (const m of open) {
    const [q] = await db.select().from(qboInvoices).where(eq(qboInvoices.docNumber, m.invoiceNumber!));
    if (!q || q.balanceCents > 0 || q.totalCents <= 0) continue;
    await recordPayment(db, m, { paidOn: q.lastPaymentDate ?? null, amountCents: q.totalCents, ref: `QuickBooks invoice ${q.docNumber}`, source: 'qbo', actorUserId: null });
    n++;
  }
  return n;
}

/** Stripe is prepared only (plan 5.7): even with a key, nothing is charged from ProTech OS. */
export function stripeStatus() {
  const hasKey = !!env().STRIPE_SECRET_KEY;
  return { state: 'off' as const, hasKey, label: hasKey ? 'Key added, billing not switched on: nothing is charged from ProTech OS yet.' : 'Off — service-plan billing through Stripe is prepared only.' };
}
