import type { AppContext, Principal } from '../../context';
import { tx } from '../../db';
import { conflict, notConfigured, providerError } from '../../http/errors';
import { randomToken, sha256Hex } from '../../ids';
import { qboCredentials } from './config';
import {
  QBO_AUTHORIZE_URL,
  QBO_MINOR_VERSION,
  QBO_REVOKE_URL,
  QBO_SANDBOX_API_BASE,
  QBO_SCOPE,
  QBO_STATE_TTL_MS,
  QBO_TOKEN_URL,
  type QboCallbackError,
} from './constants';
import { bundleFromTokenResponse, getConnectionRow, markAttention, type QboConnectionRow } from './connection';
import { decryptTokenBundle, encryptTokenBundle, type QboTokenBundle } from './crypto';
import { basicAuth, extractFault, QboHttpError, qboRequest } from './http';

const REALM_RE = /^[0-9]{1,32}$/;

interface StateRow {
  state_hash: string;
  tenant_id: string;
  user_id: string;
  browser_hash: string;
  expected_realm: string | null;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  cancelled_at: string | null;
}

/**
 * Starts the OAuth authorization-code flow. Returns the Intuit authorize URL and a browser
 * binding nonce that the route stores in an HttpOnly cookie. Only hashes are persisted.
 * A connected workspace must explicitly ask to reconnect, and a reconnect is bound to the
 * same company (realm) — a different company is never silently substituted.
 */
export async function startConnect(ctx: AppContext, principal: Principal, opts: { reconnect?: boolean }): Promise<{ authorizeUrl: string; browserNonce: string; expiresAt: string }> {
  const creds = qboCredentials(ctx);
  if (!creds) throw notConfigured('QuickBooks is not configured. Add the QBO_* settings described on this page, then restart Fieldline.', 'qbo_not_configured');
  const existing = await getConnectionRow(ctx, principal.tenantId);
  if (existing && !opts.reconnect) {
    throw conflict(
      `QuickBooks is already connected to ${existing.company_name || `company ${existing.realm_id}`}. Choose Reconnect to renew the same company, or Disconnect first to connect a different one.`,
      'qbo_already_connected',
    );
  }
  const state = randomToken(32);
  const browserNonce = randomToken(32);
  const now = ctx.clock.now();
  const expiresAt = new Date(now.getTime() + QBO_STATE_TTL_MS).toISOString();
  await tx(ctx.db, async () => {
    // One in-flight authorization per workspace: older unused states are cancelled.
    await ctx.db.prepare('UPDATE qbo_oauth_states SET cancelled_at = ? WHERE tenant_id = ? AND used_at IS NULL AND cancelled_at IS NULL').run(now.toISOString(), principal.tenantId);
    await ctx.db.prepare('DELETE FROM qbo_oauth_states WHERE tenant_id = ? AND expires_at < ?').run(principal.tenantId, new Date(now.getTime() - 86_400_000).toISOString());
    await ctx.db
      .prepare('INSERT INTO qbo_oauth_states (state_hash, tenant_id, user_id, browser_hash, expected_realm, created_at, expires_at) VALUES (?,?,?,?,?,?,?)')
      .run(sha256Hex(state), principal.tenantId, principal.userId, sha256Hex(browserNonce), existing?.realm_id ?? null, now.toISOString(), expiresAt);
  });
  const url = new URL(QBO_AUTHORIZE_URL);
  url.searchParams.set('client_id', creds.clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', QBO_SCOPE);
  url.searchParams.set('redirect_uri', creds.redirectUri);
  url.searchParams.set('state', state);
  ctx.log.info('qbo.connect_started', { tenantId: principal.tenantId, reconnect: !!existing });
  return { authorizeUrl: url.toString(), browserNonce, expiresAt };
}

export type CallbackOutcome = { ok: true; realmId: string } | { ok: false; error: QboCallbackError };

async function bestEffortRevoke(ctx: AppContext, token: string): Promise<boolean> {
  const creds = qboCredentials(ctx);
  if (!creds) return false;
  try {
    const res = await qboRequest(ctx, QBO_REVOKE_URL, {
      method: 'POST',
      headers: { Authorization: basicAuth(creds.clientId, creds.clientSecret), Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    return res.status >= 200 && res.status < 300;
  } catch {
    return false;
  }
}

/** Fetches the sandbox CompanyInfo name. Returns null on any failure (connection still stored, flagged for attention). */
async function fetchCompanyName(ctx: AppContext, accessToken: string, realmId: string): Promise<string | null> {
  try {
    const res = await qboRequest(ctx, `${QBO_SANDBOX_API_BASE}/v3/company/${realmId}/companyinfo/${realmId}?minorversion=${QBO_MINOR_VERSION}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    if (res.status !== 200 || extractFault(res.json)) {
      ctx.log.warn('qbo.company_info_failed', { status: res.status, intuitTid: res.intuitTid });
      return null;
    }
    const info = (res.json as { CompanyInfo?: { CompanyName?: unknown; LegalName?: unknown } } | null)?.CompanyInfo;
    const name = typeof info?.CompanyName === 'string' ? info.CompanyName : typeof info?.LegalName === 'string' ? info.LegalName : null;
    return name ? name.slice(0, 180) : null;
  } catch (e) {
    ctx.log.warn('qbo.company_info_failed', { kind: e instanceof QboHttpError ? e.kind : 'unknown' });
    return null;
  }
}

/**
 * Validates and completes the OAuth callback. Every check happens before the single,
 * non-retried authorization-code exchange; the state is consumed first so a replay fails.
 */
export async function handleCallback(
  ctx: AppContext,
  principal: Principal,
  params: { code?: string; state?: string; realmId?: string; error?: string },
  browserNonce: string | undefined,
): Promise<CallbackOutcome> {
  const fail = (error: QboCallbackError): CallbackOutcome => {
    ctx.log.warn('qbo.callback_rejected', { tenantId: principal.tenantId, reason: error });
    return { ok: false, error };
  };
  const now = ctx.clock.now();
  const stateRow = params.state ? ((await ctx.db.prepare('SELECT * FROM qbo_oauth_states WHERE state_hash = ?').get(sha256Hex(params.state)) as StateRow | undefined) ?? null) : null;
  const ownsState = !!stateRow && stateRow.tenant_id === principal.tenantId && stateRow.user_id === principal.userId;

  if (params.error) {
    // User cancelled or Intuit refused. Consume the state so it cannot be reused.
    if (stateRow && ownsState && !stateRow.used_at) await ctx.db.prepare('UPDATE qbo_oauth_states SET used_at = ? WHERE state_hash = ?').run(now.toISOString(), stateRow.state_hash);
    return fail(params.error === 'access_denied' ? 'access_denied' : 'provider_error');
  }
  if (!params.code || !params.state || !params.realmId) return fail('missing_parameters');
  if (!stateRow) return fail('invalid_state');
  if (!ownsState) return fail('owner_mismatch');
  if (stateRow.cancelled_at) return fail('state_cancelled');
  if (stateRow.used_at) return fail('state_replayed');
  if (new Date(stateRow.expires_at).getTime() <= now.getTime()) return fail('state_expired');
  if (!browserNonce || sha256Hex(browserNonce) !== stateRow.browser_hash) return fail('browser_mismatch');
  if (!REALM_RE.test(params.realmId)) return fail('invalid_realm');
  if (stateRow.expected_realm && stateRow.expected_realm !== params.realmId) return fail('realm_mismatch');
  const existing = await getConnectionRow(ctx, principal.tenantId);
  if (existing && existing.realm_id !== params.realmId) return fail('realm_mismatch');
  const creds = qboCredentials(ctx);
  if (!creds) return fail('not_configured');

  // Consume the state atomically BEFORE the exchange: no automatic code-exchange retries.
  const consumed = (await ctx.db
    .prepare('UPDATE qbo_oauth_states SET used_at = ? WHERE state_hash = ? AND used_at IS NULL AND cancelled_at IS NULL')
    .run(now.toISOString(), stateRow.state_hash)).changes;
  if (consumed !== 1) return fail('state_replayed');

  let bundle: QboTokenBundle;
  try {
    const res = await qboRequest(ctx, QBO_TOKEN_URL, {
      method: 'POST',
      headers: { Authorization: basicAuth(creds.clientId, creds.clientSecret), Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: params.code, redirect_uri: creds.redirectUri }).toString(),
    });
    if (res.status < 200 || res.status >= 300) {
      ctx.log.warn('qbo.token_exchange_http_error', { status: res.status, intuitTid: res.intuitTid });
      return fail('token_exchange_failed');
    }
    bundle = bundleFromTokenResponse(res.json, params.realmId, ctx.clock.now());
  } catch (e) {
    ctx.log.warn('qbo.token_exchange_failed', { kind: e instanceof QboHttpError ? e.kind : 'unknown' });
    return fail('token_exchange_failed');
  }

  const companyName = await fetchCompanyName(ctx, bundle.accessToken, params.realmId);
  const ciphertext = encryptTokenBundle(creds.key, principal.tenantId, bundle);
  const stored = await tx(ctx.db, async (): Promise<QboCallbackError | null> => {
    const st = await ctx.db.prepare('SELECT cancelled_at FROM qbo_oauth_states WHERE state_hash = ?').get(stateRow.state_hash) as { cancelled_at: string | null } | undefined;
    if (!st || st.cancelled_at) return 'connection_cancelled';
    const current = await getConnectionRow(ctx, principal.tenantId);
    if (current && current.realm_id !== params.realmId) return 'realm_mismatch';
    const ts = ctx.clock.now().toISOString();
    if (current) {
      await ctx.db
        .prepare(
          `UPDATE qbo_connections SET company_name = ?, token_ciphertext = ?, access_expires_at = ?, refresh_expires_at = ?, status = ?, last_error = ?,
             last_checked_at = ?, refresh_lock_id = NULL, refresh_lock_expires_at = NULL, updated_at = ? WHERE tenant_id = ?`,
        )
        .run(
          companyName ?? current.company_name,
          ciphertext,
          bundle.accessExpiresAt,
          bundle.refreshExpiresAt,
          companyName ? 'connected' : 'attention',
          companyName ? null : 'company_lookup_failed',
          ts,
          ts,
          principal.tenantId,
        );
    } else {
      await ctx.db
        .prepare(
          `INSERT INTO qbo_connections (tenant_id, realm_id, company_name, environment, token_ciphertext, access_expires_at, refresh_expires_at,
             connected_at, last_checked_at, status, last_error, updated_at) VALUES (?,?,?,'sandbox',?,?,?,?,?,?,?,?)`,
        )
        .run(
          principal.tenantId,
          params.realmId,
          companyName ?? '',
          ciphertext,
          bundle.accessExpiresAt,
          bundle.refreshExpiresAt,
          ts,
          ts,
          companyName ? 'connected' : 'attention',
          companyName ? null : 'company_lookup_failed',
          ts,
        );
    }
    return null;
  });
  if (stored) {
    // Disconnected (or company changed) while the exchange was in flight: discard the new grant.
    await bestEffortRevoke(ctx, bundle.refreshToken);
    return fail(stored);
  }
  ctx.log.info('qbo.connected', { tenantId: principal.tenantId, realmId: params.realmId });
  return { ok: true, realmId: params.realmId };
}

/**
 * Revokes the stored grant at Intuit. Only a confirmed revocation removes the connection.
 * Outstanding OAuth states are cancelled first so an in-flight callback cannot reconnect.
 * `removeLocalOnly` is an explicit owner choice when revocation cannot be confirmed.
 */
export async function disconnect(ctx: AppContext, principal: Principal, opts: { removeLocalOnly?: boolean } = {}) {
  const now = ctx.clock.now().toISOString();
  await ctx.db.prepare('UPDATE qbo_oauth_states SET cancelled_at = ? WHERE tenant_id = ? AND cancelled_at IS NULL').run(now, principal.tenantId);
  const row: QboConnectionRow | null = await getConnectionRow(ctx, principal.tenantId);
  if (!row) return { disconnected: true, revoked: false, wasConnected: false };
  if (opts.removeLocalOnly) {
    await ctx.db.prepare('DELETE FROM qbo_connections WHERE tenant_id = ?').run(principal.tenantId);
    ctx.log.warn('qbo.removed_without_revocation', { tenantId: principal.tenantId });
    return { disconnected: true, revoked: false, wasConnected: true };
  }
  const creds = qboCredentials(ctx);
  if (!creds) throw notConfigured('QuickBooks settings are missing, so Fieldline cannot revoke the authorization. Restore the QBO_* settings or remove the connection locally and revoke access in your Intuit account.', 'qbo_not_configured');
  let token: string;
  try {
    token = decryptTokenBundle(creds.key, principal.tenantId, row.token_ciphertext).refreshToken;
  } catch {
    await markAttention(ctx, principal.tenantId, 'token_decrypt_failed');
    throw providerError('Stored QuickBooks credentials cannot be decrypted, so revocation could not be sent. Revoke access in your Intuit account, then remove the connection locally.', 'qbo_revoke_failed', 502, false);
  }
  let ok = false;
  let status = 0;
  try {
    const res = await qboRequest(ctx, QBO_REVOKE_URL, {
      method: 'POST',
      headers: { Authorization: basicAuth(creds.clientId, creds.clientSecret), Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    status = res.status;
    ok = res.status >= 200 && res.status < 300;
    if (!ok) ctx.log.warn('qbo.revoke_failed', { status: res.status, intuitTid: res.intuitTid });
  } catch (e) {
    ctx.log.warn('qbo.revoke_failed', { kind: e instanceof QboHttpError ? e.kind : 'unknown' });
  }
  if (!ok) {
    await markAttention(ctx, principal.tenantId, 'revoke_failed');
    throw providerError(
      `QuickBooks did not confirm the revocation${status ? ` (HTTP ${status})` : ''}. The connection is still stored; try again, or revoke access in your Intuit account and then remove it locally.`,
      'qbo_revoke_failed',
      502,
      true,
    );
  }
  await ctx.db.prepare('DELETE FROM qbo_connections WHERE tenant_id = ?').run(principal.tenantId);
  ctx.log.info('qbo.disconnected', { tenantId: principal.tenantId });
  return { disconnected: true, revoked: true, wasConnected: true };
}
