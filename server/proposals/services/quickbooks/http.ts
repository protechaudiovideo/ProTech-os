import type { AppContext } from '../../context';
import { QBO_CREDENTIAL_HOSTS, QBO_FETCH_TIMEOUT_MS } from './constants';

/** A sanitized provider failure. `kind` drives user-facing messages; nothing here contains secrets. */
export class QboHttpError extends Error {
  constructor(
    public kind: 'network' | 'timeout' | 'redirect' | 'http' | 'fault' | 'invalid_response',
    public status: number,
    public intuitTid: string | null,
    public providerCode: string | null = null,
    public faultType: string | null = null,
  ) {
    super(`QuickBooks request failed (${kind}${status ? ` ${status}` : ''})`);
  }
}

export interface QboResponse {
  status: number;
  intuitTid: string | null;
  json: unknown;
}

/**
 * Credential-bearing request to an allowlisted Intuit host. Redirects are never followed
 * (a 3xx is a failure), every request has a bounded timeout, and the response body is
 * parsed as JSON without ever being logged.
 */
export async function qboRequest(ctx: AppContext, url: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string }): Promise<QboResponse> {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !QBO_CREDENTIAL_HOSTS.has(u.hostname) || u.username || u.password) {
    throw new Error(`Refusing to send QuickBooks credentials to ${u.protocol}//${u.hostname}`);
  }
  const doFetch = ctx.providers?.qboFetch ?? ctx.fetch;
  let res: Response;
  try {
    res = await doFetch(url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(QBO_FETCH_TIMEOUT_MS),
    });
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    throw new QboHttpError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network', 0, null);
  }
  const intuitTid = res.headers.get('intuit_tid');
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400) || res.status === 0) {
    throw new QboHttpError('redirect', res.status, intuitTid);
  }
  const text = await res.text().catch(() => '');
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: res.status, intuitTid, json };
}

export function basicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64')}`;
}

/** Extracts a QuickBooks Fault (which may arrive with HTTP 200) as allowlisted diagnostics. */
export function extractFault(json: unknown): { type: string | null; code: string | null } | null {
  if (!json || typeof json !== 'object') return null;
  const root = json as Record<string, unknown>;
  const fault = (root.Fault ?? (root.IntuitResponse as Record<string, unknown> | undefined)?.Fault ?? root.fault) as
    | { type?: unknown; Error?: unknown; error?: unknown }
    | undefined;
  if (!fault || typeof fault !== 'object') return null;
  const errs = (fault.Error ?? fault.error) as unknown;
  const first = Array.isArray(errs) ? (errs[0] as Record<string, unknown> | undefined) : undefined;
  const code = first && (typeof first.code === 'string' || typeof first.code === 'number') ? String(first.code).slice(0, 20) : null;
  const type = typeof fault.type === 'string' ? fault.type.slice(0, 40) : null;
  return { type, code };
}
