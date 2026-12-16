import type { AppContext } from '../../context';
import { busy, conflict, notConfigured, providerError } from '../../http/errors';
import { newId } from '../../ids';
import { checkQboConfig, qboCredentials } from './config';
import {
  QBO_ENTITIES,
  QBO_ENVIRONMENT,
  QBO_REFRESH_LEASE_MS,
  QBO_REFRESH_SKEW_MS,
  QBO_SCOPE,
  QBO_SCOPE_DISCLOSURE,
  QBO_TOKEN_URL,
  type QboEntity,
} from './constants';
import { decryptTokenBundle, encryptTokenBundle, QboCryptoError, type QboTokenBundle } from './crypto';
import { basicAuth, QboHttpError, qboRequest } from './http';

export interface QboConnectionRow {
  tenant_id: string;
  realm_id: string;
  company_name: string;
  environment: string;
  token_ciphertext: string;
  access_expires_at: string;
  refresh_expires_at: string | null;
  connected_at: string;
  last_checked_at: string | null;
  status: 'connected' | 'attention';
  last_error: string | null;
  refresh_lock_id: string | null;
  refresh_lock_expires_at: string | null;
  updated_at: string;
}

/** Attention reason codes (stored in last_error; mapped to text in the UI). */
export type QboAttention =
  | 'reconnect_required'
  | 'refresh_failed'
  | 'authorization_failed'
  | 'token_decrypt_failed'
  | 'company_lookup_failed'
  | 'revoke_failed'
  | 'config_invalid';

export interface QboStatus {
  state: 'not_configured' | 'ready' | 'connected' | 'attention';
  environment: typeof QBO_ENVIRONMENT;
  productionEnabled: false;
  configured: boolean;
  missing: string[];
  problems: string[];
  callbackUri: string;
  configuredRedirectUri: string | null;
  scope: string;
  scopeDisclosure: string;
  connection: null | {
    realmId: string;
    companyName: string;
    connectedAt: string;
    lastCheckedAt: string | null;
    status: 'connected' | 'attention';
    attention: QboAttention | null;
  };
  capabilities: { reads: readonly QboEntity[]; writes: readonly string[] };
}

export async function getConnectionRow(ctx: AppContext, tenantId: string): Promise<QboConnectionRow | null> {
  return (await ctx.db.prepare('SELECT * FROM qbo_connections WHERE tenant_id = ?').get(tenantId) as QboConnectionRow | undefined) ?? null;
}

/** Setup/connection status only. Never includes tokens, secrets, client ID or ciphertext. */
export async function qboStatus(ctx: AppContext, tenantId: string): Promise<QboStatus> {
  const check = checkQboConfig(ctx);
  const row = await getConnectionRow(ctx, tenantId);
  let state: QboStatus['state'];
  let attention: QboAttention | null = row ? ((row.last_error as QboAttention | null) ?? null) : null;
  if (row) {
    if (!check.configured) {
      state = 'attention';
      attention = attention ?? 'config_invalid';
    } else state = row.status === 'connected' ? 'connected' : 'attention';
  } else state = check.configured ? 'ready' : 'not_configured';
  return {
    state,
    environment: QBO_ENVIRONMENT,
    productionEnabled: false,
    configured: check.configured,
    missing: check.missing,
    problems: check.problems,
    callbackUri: check.expectedRedirectUri,
    configuredRedirectUri: check.configuredRedirectUri,
    scope: QBO_SCOPE,
    scopeDisclosure: QBO_SCOPE_DISCLOSURE,
    connection: row
      ? {
          realmId: row.realm_id,
          companyName: row.company_name,
          connectedAt: row.connected_at,
          lastCheckedAt: row.last_checked_at,
          status: row.status,
          attention: row.status === 'attention' || !check.configured ? attention : null,
        }
      : null,
    capabilities: { reads: QBO_ENTITIES, writes: [] },
  };
}

export async function markAttention(ctx: AppContext, tenantId: string, reason: QboAttention): Promise<void> {
  await ctx.db
    .prepare("UPDATE qbo_connections SET status = 'attention', last_error = ?, updated_at = ? WHERE tenant_id = ?")
    .run(reason, ctx.clock.now().toISOString(), tenantId);
}

export async function markHealthy(ctx: AppContext, tenantId: string): Promise<void> {
  const now = ctx.clock.now().toISOString();
  await ctx.db.prepare("UPDATE qbo_connections SET status = 'connected', last_error = NULL, last_checked_at = ?, updated_at = ? WHERE tenant_id = ?").run(now, now, tenantId);
}

/** Parses an Intuit token response into a bundle. Throws QboHttpError('invalid_response') when incomplete. */
export function bundleFromTokenResponse(json: unknown, realmId: string, now: Date): QboTokenBundle {
  const j = (json ?? {}) as Record<string, unknown>;
  const access = j.access_token;
  const refresh = j.refresh_token;
  const expiresIn = Number(j.expires_in);
  const refreshIn = j.x_refresh_token_expires_in === undefined ? NaN : Number(j.x_refresh_token_expires_in);
  if (typeof access !== 'string' || !access || typeof refresh !== 'string' || !refresh || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new QboHttpError('invalid_response', 200, null);
  }
  return {
    accessToken: access,
    refreshToken: refresh,
    accessExpiresAt: new Date(now.getTime() + expiresIn * 1000).toISOString(),
    refreshExpiresAt: Number.isFinite(refreshIn) && refreshIn > 0 ? new Date(now.getTime() + refreshIn * 1000).toISOString() : null,
    realmId,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Returns a usable access token, refreshing within 60 s of expiry.
 * Concurrent refreshes are serialized by a 45 s database lease; waiters re-read the
 * rotated token instead of refreshing again. Rotated refresh tokens are stored atomically
 * (conditional on holding the lease). Ambiguous/provider failures keep the existing
 * connection and surface attention; invalid_grant requires reconnecting.
 */
export async function getAccessToken(ctx: AppContext, tenantId: string): Promise<{ accessToken: string; realmId: string }> {
  const creds = qboCredentials(ctx);
  if (!creds) throw notConfigured('QuickBooks is not configured on this server.', 'qbo_not_configured');
  const deadline = Date.now() + 5_000;
  for (;;) {
    const row = await getConnectionRow(ctx, tenantId);
    if (!row) throw conflict('QuickBooks is not connected.', 'qbo_not_connected');
    let bundle: QboTokenBundle;
    try {
      bundle = decryptTokenBundle(creds.key, tenantId, row.token_ciphertext);
    } catch (e) {
      if (e instanceof QboCryptoError) {
        await markAttention(ctx, tenantId, 'token_decrypt_failed');
        throw providerError('Stored QuickBooks credentials could not be decrypted with the current encryption key. Reconnect QuickBooks.', 'qbo_reconnect_required', 409, false);
      }
      throw e;
    }
    if (bundle.realmId !== row.realm_id) {
      await markAttention(ctx, tenantId, 'token_decrypt_failed');
      throw providerError('Stored QuickBooks credentials do not match the connected company. Reconnect QuickBooks.', 'qbo_reconnect_required', 409, false);
    }
    const nowMs = ctx.clock.now().getTime();
    if (new Date(bundle.accessExpiresAt).getTime() - nowMs > QBO_REFRESH_SKEW_MS) return { accessToken: bundle.accessToken, realmId: row.realm_id };

    // Need a refresh: acquire the lease.
    const lockId = newId('qlk');
    const nowIso = new Date(nowMs).toISOString();
    const got = (await ctx.db
      .prepare(
        `UPDATE qbo_connections SET refresh_lock_id = ?, refresh_lock_expires_at = ?
         WHERE tenant_id = ? AND (refresh_lock_id IS NULL OR refresh_lock_expires_at IS NULL OR refresh_lock_expires_at <= ?)`,
      )
      .run(lockId, new Date(nowMs + QBO_REFRESH_LEASE_MS).toISOString(), tenantId, nowIso)).changes;
    if (got === 0) {
      if (Date.now() > deadline) throw busy('QuickBooks credentials are being refreshed by another request. Try again in a moment.');
      await sleep(100);
      continue;
    }
    const release = async () => await ctx.db.prepare('UPDATE qbo_connections SET refresh_lock_id = NULL, refresh_lock_expires_at = NULL WHERE tenant_id = ? AND refresh_lock_id = ?').run(tenantId, lockId);
    // Another request may have refreshed between our read and the lease.
    const current = await getConnectionRow(ctx, tenantId);
    if (!current) throw conflict('QuickBooks is not connected.', 'qbo_not_connected');
    if (current.token_ciphertext !== row.token_ciphertext) {
      await release();
      continue;
    }
    let res;
    try {
      res = await qboRequest(ctx, QBO_TOKEN_URL, {
        method: 'POST',
        headers: { Authorization: basicAuth(creds.clientId, creds.clientSecret), Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: bundle.refreshToken }).toString(),
      });
    } catch (e) {
      await release();
      await markAttention(ctx, tenantId, 'refresh_failed');
      ctx.log.warn('qbo.refresh_failed', { tenantId, kind: e instanceof QboHttpError ? e.kind : 'unknown' });
      throw providerError('QuickBooks did not confirm a credential refresh. Your connection was kept; try again shortly.', 'qbo_refresh_failed', 502, true);
    }
    if (res.status === 400 && (res.json as { error?: unknown } | null)?.error === 'invalid_grant') {
      await release();
      await markAttention(ctx, tenantId, 'reconnect_required');
      ctx.log.warn('qbo.refresh_invalid_grant', { tenantId, intuitTid: res.intuitTid });
      throw providerError('QuickBooks no longer accepts the saved authorization. Reconnect QuickBooks.', 'qbo_reconnect_required', 409, false);
    }
    if (res.status < 200 || res.status >= 300) {
      await release();
      await markAttention(ctx, tenantId, 'refresh_failed');
      ctx.log.warn('qbo.refresh_http_error', { tenantId, status: res.status, intuitTid: res.intuitTid });
      throw providerError('QuickBooks rejected the credential refresh. Your connection was kept; try again shortly.', 'qbo_refresh_failed', 502, true);
    }
    let next: QboTokenBundle;
    try {
      next = bundleFromTokenResponse(res.json, row.realm_id, ctx.clock.now());
    } catch {
      await release();
      await markAttention(ctx, tenantId, 'refresh_failed');
      throw providerError('QuickBooks returned an incomplete credential refresh. Your connection was kept.', 'qbo_refresh_failed', 502, true);
    }
    const ciphertext = encryptTokenBundle(creds.key, tenantId, next);
    const stored = (await ctx.db
      .prepare(
        `UPDATE qbo_connections SET token_ciphertext = ?, access_expires_at = ?, refresh_expires_at = ?, status = 'connected', last_error = NULL,
           refresh_lock_id = NULL, refresh_lock_expires_at = NULL, updated_at = ?
         WHERE tenant_id = ? AND refresh_lock_id = ?`,
      )
      .run(ciphertext, next.accessExpiresAt, next.refreshExpiresAt, ctx.clock.now().toISOString(), tenantId, lockId)).changes;
    if (stored === 0) {
      // Lease lost (e.g. disconnected meanwhile). Do not resurrect the connection.
      throw conflict('The QuickBooks connection changed during a credential refresh. Reload and try again.', 'qbo_connection_changed');
    }
    ctx.log.info('qbo.refreshed', { tenantId, intuitTid: res.intuitTid });
    return { accessToken: next.accessToken, realmId: row.realm_id };
  }
}
