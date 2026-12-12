// QuickBooks Online, read only (plan 5.7; MNY-040..MNY-044). Off until QBO_CLIENT_ID and QBO_CLIENT_SECRET are set
// and an admin connects the company (OAuth, on the Invoices page). Once connected, an hourly job reads invoices and
// payments into core.qbo_invoices and marks a milestone paid when the QuickBooks invoice with its invoice number has
// no balance left. Nothing is ever written to QuickBooks (creating invoices and bills is the next step, not built).
// Tokens are sealed with DATA_ENCRYPTION_KEY. Tests hand in a fake fetch; nothing in tests reaches Intuit.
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

const AUTH_URL = 'https://appcenter.intuit.com/connect/oauth2';
const TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const apiBase = () => (env().QBO_ENVIRONMENT === 'sandbox' ? 'https://sandbox-quickbooks.api.intuit.com' : 'https://quickbooks.api.intuit.com');
const ID = 'default';

interface Tokens { accessToken: string; refreshToken: string; accessExpiresAt: number }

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
    label: missing.length ? `Off — add ${missing.join(' and ')} in settings to turn on` : connected ? 'Connected (read only)' : 'Not connected — an admin connects the company',
    missing, realmId: connected ? c!.realmId : null, connectedAt: connected ? c!.connectedAt : null,
    lastSyncAt: c?.lastSyncAt ?? null, lastSyncStatus: c?.lastSyncStatus ?? null, lastSyncDetail: c?.lastSyncDetail ?? null,
    writes: false,
  };
}

/** Step 1: the Intuit sign-in link (admins). */
export async function qboConnectUrl(db: Db): Promise<string> {
  const missing = qboMissing();
  if (missing.length) throw badRequest(`QuickBooks is off: add ${missing.join(' and ')} first.`, 'not_configured');
  const state = randomBytes(24).toString('base64url');
  await db.insert(qboConnection).values({ id: ID, pendingState: state, updatedAt: new Date() })
    .onConflictDoUpdate({ target: qboConnection.id, set: { pendingState: state, updatedAt: new Date() } });
  const q = new URLSearchParams({ client_id: env().QBO_CLIENT_ID!, response_type: 'code', scope: 'com.intuit.quickbooks.accounting', redirect_uri: redirectUri(), state });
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
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!res.ok || !data.access_token || !data.refresh_token) throw badRequest(`QuickBooks refused the sign-in (${res.status}).`, 'qbo_auth');
  return { accessToken: data.access_token, refreshToken: data.refresh_token, accessExpiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
}

/** Step 2: Intuit sends the admin back with a code (checked against the state we issued). */
export async function qboCallback(db: Db, q: { code?: string; state?: string; realmId?: string }, userId: string) {
  const c = await connection(db);
  if (!q.code || !q.state || !q.realmId || !c?.pendingState || q.state !== c.pendingState) throw badRequest('That QuickBooks sign-in link is not valid any more. Try Connect again.', 'qbo_state');
  const tokens = await tokenCall({ grant_type: 'authorization_code', code: q.code, redirect_uri: redirectUri() });
  await db.update(qboConnection).set({
    realmId: q.realmId, sealedTokens: seal(tokens), pendingState: null, connectedAt: new Date(), connectedById: userId, disconnectedAt: null, updatedAt: new Date(),
  }).where(eq(qboConnection.id, ID));
}

export async function qboDisconnect(db: Db) {
  await db.update(qboConnection).set({ sealedTokens: null, disconnectedAt: new Date(), updatedAt: new Date() }).where(eq(qboConnection.id, ID));
}

async function accessToken(db: Db): Promise<{ token: string; realmId: string } | null> {
  const c = await connection(db);
  if (!c?.sealedTokens || c.disconnectedAt || !c.realmId) return null;
  let t = unseal<Tokens | null>(c.sealedTokens, null);
  if (!t) return null;
  if (t.accessExpiresAt - Date.now() < 60_000) {
    t = await tokenCall({ grant_type: 'refresh_token', refresh_token: t.refreshToken });
    await db.update(qboConnection).set({ sealedTokens: seal(t), updatedAt: new Date() }).where(eq(qboConnection.id, ID));
  }
  return { token: t.accessToken, realmId: c.realmId };
}

async function query<T>(auth: { token: string; realmId: string }, entity: string, since: Date | null): Promise<T[]> {
  const where = since ? ` WHERE MetaData.LastUpdatedTime > '${since.toISOString()}'` : '';
  const out: T[] = [];
  for (let start = 1; start < 10_000; start += 500) {
    const sqlText = `SELECT * FROM ${entity}${where} STARTPOSITION ${start} MAXRESULTS 500`;
    const res = await fetchImpl(`${apiBase()}/v3/company/${encodeURIComponent(auth.realmId)}/query?query=${encodeURIComponent(sqlText)}&minorversion=73`, {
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
