/**
 * QuickBooks Online (sandbox) constants. Endpoints verified 2026-11-18 — see docs/PROVIDER_NOTES.md.
 * Only these exact hosts may receive credentials.
 */
export const QBO_AUTHORIZE_URL = 'https://appcenter.intuit.com/connect/oauth2';
export const QBO_TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
export const QBO_REVOKE_URL = 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke';
export const QBO_SANDBOX_API_BASE = 'https://sandbox-quickbooks.api.intuit.com';
export const QBO_SCOPE = 'com.intuit.quickbooks.accounting';
export const QBO_MINOR_VERSION = '75';
export const QBO_ENVIRONMENT = 'sandbox' as const;

/** Hosts that may receive Intuit credentials (exact match). */
export const QBO_CREDENTIAL_HOSTS = new Set(['oauth.platform.intuit.com', 'developer.api.intuit.com', 'sandbox-quickbooks.api.intuit.com']);

export const QBO_STATE_TTL_MS = 10 * 60_000;
export const QBO_REFRESH_LEASE_MS = 45_000;
export const QBO_REFRESH_SKEW_MS = 60_000;
export const QBO_FETCH_TIMEOUT_MS = 15_000;
export const QBO_PAGE_SIZE = 50;
export const QBO_MAX_PAGE = 200;

export const QBO_ENTITIES = ['Customer', 'Item', 'Invoice'] as const;
export type QboEntity = (typeof QBO_ENTITIES)[number];

export const QBO_BROWSER_COOKIE = 'fl_qbo_browser';
// ProTech OS: the browser reaches Fieldline's /api/quickbooks/callback through the bridge at /api/proposals.
export const QBO_CALLBACK_PATH = '/api/proposals/quickbooks/callback';

export const QBO_SCOPE_DISCLOSURE =
  'Intuit grants the com.intuit.quickbooks.accounting scope, which permits reading and writing accounting data in the connected company. Fieldline uses it only to read company details and preview Customers, Items and Invoices in a sandbox company. Fieldline never creates, edits or deletes QuickBooks records.';

/** Allowlisted callback error codes shown to the browser (never provider text, codes or tokens). */
export const QBO_CALLBACK_ERRORS = [
  'access_denied',
  'missing_parameters',
  'invalid_state',
  'state_expired',
  'state_replayed',
  'state_cancelled',
  'owner_mismatch',
  'browser_mismatch',
  'realm_mismatch',
  'invalid_realm',
  'not_configured',
  'token_exchange_failed',
  'connection_cancelled',
  'session_required',
  'provider_error',
] as const;
export type QboCallbackError = (typeof QBO_CALLBACK_ERRORS)[number];
