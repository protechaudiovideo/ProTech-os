import type { AppContext } from '../../context';
import { QBO_CALLBACK_PATH } from './constants';

export interface QboConfigCheck {
  /** All four settings present and valid. */
  configured: boolean;
  /** Env var names that are absent. */
  missing: string[];
  /** Human-readable problems with values that are present. Never includes secret values. */
  problems: string[];
  /** The exact redirect URI to register with Intuit for this deployment. */
  expectedRedirectUri: string;
  /** The configured redirect URI (not secret), when present. */
  configuredRedirectUri: string | null;
}

export interface QboCredentials {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  key: Buffer;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Decodes a base64 key and requires exactly 32 bytes. Returns null when invalid. */
export function decodeEncryptionKey(value: string): Buffer | null {
  const v = value.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(v) || v.length % 4 !== 0) return null;
  const buf = Buffer.from(v, 'base64');
  if (buf.length !== 32) return null;
  // Round-trip check guards against lenient decoding of malformed input.
  if (buf.toString('base64') !== v) return null;
  return buf;
}

export function checkQboConfig(ctx: AppContext): QboConfigCheck {
  const q = ctx.config.qbo;
  const expectedRedirectUri = `${ctx.config.baseUrl}${QBO_CALLBACK_PATH}`;
  const missing: string[] = [];
  if (!q.clientId) missing.push('QBO_CLIENT_ID');
  if (!q.clientSecret) missing.push('QBO_CLIENT_SECRET');
  if (!q.redirectUri) missing.push('QBO_REDIRECT_URI');
  if (!q.encryptionKey) missing.push('QBO_TOKEN_ENCRYPTION_KEY');
  const problems: string[] = [];
  if (q.redirectUri) {
    let u: URL | null = null;
    try {
      u = new URL(q.redirectUri);
    } catch {
      problems.push('QBO_REDIRECT_URI is not a valid absolute URL.');
    }
    if (u) {
      const loopback = LOOPBACK.has(u.hostname);
      if (u.protocol !== 'https:') {
        if (!(u.protocol === 'http:' && loopback && ctx.config.env !== 'production')) {
          problems.push('QBO_REDIRECT_URI must use https (plain http is accepted only for localhost during development).');
        }
      }
      if (u.username || u.password) problems.push('QBO_REDIRECT_URI must not contain credentials.');
      if (u.hash || u.search) problems.push('QBO_REDIRECT_URI must not contain a query string or fragment.');
      if (u.pathname !== QBO_CALLBACK_PATH) problems.push(`QBO_REDIRECT_URI must end with ${QBO_CALLBACK_PATH}.`);
      if (u.origin !== ctx.config.origin) {
        problems.push(`QBO_REDIRECT_URI must be on this app's origin (${ctx.config.origin}) so your signed-in session returns with the callback. Register ${expectedRedirectUri}.`);
      }
    }
  }
  if (q.encryptionKey && !decodeEncryptionKey(q.encryptionKey)) {
    problems.push('QBO_TOKEN_ENCRYPTION_KEY must be 32 random bytes encoded as base64 (generate with: openssl rand -base64 32).');
  }
  return {
    configured: missing.length === 0 && problems.length === 0,
    missing,
    problems,
    expectedRedirectUri,
    configuredRedirectUri: q.redirectUri ?? null,
  };
}

/** Returns validated credentials or null when not configured. */
export function qboCredentials(ctx: AppContext): QboCredentials | null {
  const check = checkQboConfig(ctx);
  if (!check.configured) return null;
  const q = ctx.config.qbo;
  return { clientId: q.clientId!, clientSecret: q.clientSecret!, redirectUri: q.redirectUri!, key: decodeEncryptionKey(q.encryptionKey!)! };
}
