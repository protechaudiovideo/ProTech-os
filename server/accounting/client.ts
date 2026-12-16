// QuickBooks Online Accounting API v3 for the accounting sync (docs/features/accounting.md ACC-010..ACC-014).
// Every call goes through qboFetch (server/money/qbo.ts), so tests fake one function and nothing reaches Intuit.
//  - Writes carry Intuit's `requestid` so a retried POST is applied once.
//  - 401 → one forced token refresh and a retry; a refresh Intuit refuses is a QboAuthError (Ben reconnects).
//  - 429 (QuickBooks allows about 500 requests a minute per company) → QboError kind 'rate': the run stops and
//    picks up again later. 5xx, timeouts and network failures → 'transient' (the same requestid is reused).
//  - A QuickBooks Fault → 'fault' with its code and a plain sentence (plainFault) for the sync log.
// Nothing here logs tokens or bodies.
import { createHash } from 'node:crypto';
import type { Db } from '../db';
import { QBO_MINOR_VERSION, QboAuthError, qboApiBase, qboAuth, qboFetch } from '../money/qbo';

export type QboErrorKind = 'rate' | 'transient' | 'fault' | 'stale' | 'not_found';

export class QboError extends Error {
  constructor(public kind: QboErrorKind, message: string, public code: string | null = null, public status = 0) {
    super(message);
  }
}

/** Turns a QuickBooks Fault into plain words for Ben (and keeps the code). */
export function plainFault(code: string | null, message: string | null, detail: string | null): string {
  const d = (detail ?? message ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  switch (code) {
    case '6240': return `QuickBooks already has a customer, vendor or employee with that name. Pick the match on the Accounting page or rename one of them. (${d})`;
    case '6140': return `QuickBooks already has a transaction with that number. (${d})`;
    case '610': return `The QuickBooks record it points to was deleted or made inactive. Check the mapping on the Accounting page. (${d})`;
    case '5010': return 'Someone changed this record in QuickBooks at the same moment. It will be tried again.';
    case '2020': return `QuickBooks needs a field that was missing. (${d})`;
    case '2500': case '2050': return `QuickBooks did not accept a value. (${d})`;
    case '6000': return `QuickBooks refused it: ${d}`;
    case '3100': case '3200': return 'QuickBooks did not accept the sign-in. An admin connects QuickBooks again.';
    default: return d ? `QuickBooks said: ${d}` : 'QuickBooks refused the request.';
  }
}

/** A UUID-shaped id that is always the same for the same key (Intuit's requestid allows up to 50 characters). */
export function stableRequestId(key: string): string {
  const h = createHash('sha256').update(key).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** QuickBooks query language string literal. */
export const qstr = (v: string) => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

type Json = Record<string, unknown>;

export interface QboClient {
  realmId: string;
  calls: number;
  get<T = Json>(entity: string, id: string): Promise<T>;
  /** SELECT … with paging; returns every row. */
  query<T = Json>(entity: string, where?: string, max?: number): Promise<T[]>;
  /** POST /<entity>[?operation=…] with requestid; returns the entity. */
  write<T = Json>(entity: string, body: Json, requestId: string, operation?: 'void' | 'delete' | 'update', include?: string): Promise<T>;
  /** Change data capture since a time (deleted records come back with status "Deleted"). */
  cdc(entities: string[], since: Date): Promise<Record<string, Json[]>>;
}

/** A client for the connected company, or null when QuickBooks is not connected. Throws QboAuthError. */
export async function qboClient(db: Db): Promise<QboClient | null> {
  let auth = await qboAuth(db);
  if (!auth) return null;
  const realm = auth.realmId;
  const base = () => `${qboApiBase()}/v3/company/${encodeURIComponent(realm)}`;

  async function call(method: 'GET' | 'POST', path: string, params: Record<string, string>, body?: Json): Promise<Json> {
    const q = new URLSearchParams({ ...params, minorversion: QBO_MINOR_VERSION });
    const url = `${base()}${path}?${q}`;
    for (let attempt = 0; ; attempt++) {
      client.calls++;
      let res: Response;
      try {
        res = await qboFetch(url, {
          method,
          headers: { Authorization: `Bearer ${auth!.token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch {
        throw new QboError('transient', 'QuickBooks could not be reached. It will be tried again.');
      }
      if (res.status === 401 && attempt === 0) {
        auth = await qboAuth(db, { force: true });
        if (!auth || auth.realmId !== realm) throw new QboAuthError('QuickBooks company changed. Check the connection.', true);
        continue;
      }
      if (res.status === 401 || res.status === 403) throw new QboAuthError(`QuickBooks refused the sign-in (${res.status}). An admin connects QuickBooks again.`, true);
      if (res.status === 429) throw new QboError('rate', 'QuickBooks asked us to slow down. The rest is sent in the next run.', null, 429);
      const json = (await res.json().catch(() => null)) as Json | null;
      const fault = (json?.Fault ?? null) as { Error?: Array<{ code?: string; Message?: string; Detail?: string }>; type?: string } | null;
      if (fault) {
        const e = fault.Error?.[0];
        const code = e?.code != null ? String(e.code) : null;
        if (code === '3200' || code === '3100' || fault.type === 'AUTHENTICATION') throw new QboAuthError(plainFault(code, e?.Message ?? null, e?.Detail ?? null), true);
        if (code === '5010') throw new QboError('stale', plainFault(code, null, null), code, res.status);
        if (code === '610' && method === 'GET') throw new QboError('not_found', plainFault(code, e?.Message ?? null, e?.Detail ?? null), code, res.status);
        if (res.status >= 500) throw new QboError('transient', `QuickBooks had a problem (${res.status}). It will be tried again.`, code, res.status);
        throw new QboError('fault', plainFault(code, e?.Message ?? null, e?.Detail ?? null), code, res.status);
      }
      if (res.status >= 500) throw new QboError('transient', `QuickBooks had a problem (${res.status}). It will be tried again.`, null, res.status);
      if (!res.ok || !json) throw new QboError('fault', `QuickBooks answered ${res.status}.`, null, res.status);
      return json;
    }
  }

  const client: QboClient = {
    realmId: realm,
    calls: 0,
    async get(entity, id) {
      const json = await call('GET', `/${entity.toLowerCase()}/${encodeURIComponent(id)}`, {});
      return json[entity] as never;
    },
    async query(entity, where, max = 1000) {
      const out: Json[] = [];
      for (let start = 1; start < 100_000; start += max) {
        const sqlText = `SELECT * FROM ${entity}${where ? ` WHERE ${where}` : ''} STARTPOSITION ${start} MAXRESULTS ${max}`;
        const json = await call('GET', '/query', { query: sqlText });
        if (entity === 'TimeActivity') {
          const result = json.QueryResponse as Json | undefined;
          if (!result || typeof result !== 'object' || Array.isArray(result) ||
              (entity in result && !Array.isArray(result[entity])) ||
              (Number(result.totalCount) > 0 && !(entity in result))) {
            throw new QboError('fault', 'QuickBooks returned an incomplete time lookup.');
          }
        }
        const page = ((json.QueryResponse as Json | undefined)?.[entity] as Json[] | undefined) ?? [];
        out.push(...page);
        if (page.length < max) break;
        if (entity === 'TimeActivity' && start + max >= 100_000) throw new QboError('fault', 'Time lookup exceeded the page limit.');
      }
      return out as never;
    },
    async write(entity, body, requestId, operation, include) {
      const params: Record<string, string> = { requestid: requestId };
      if (operation) params.operation = operation;
      if (include) params.include = include;
      const json = await call('POST', `/${entity.toLowerCase()}`, params, body);
      return json[entity] as never;
    },
    async cdc(entities, since) {
      const json = await call('GET', '/cdc', { entities: entities.join(','), changedSince: since.toISOString() });
      const out: Record<string, Json[]> = {};
      for (const block of (json.CDCResponse as Array<{ QueryResponse?: Array<Record<string, unknown>> }> | undefined) ?? []) {
        for (const qr of block.QueryResponse ?? []) {
          for (const e of entities) if (Array.isArray(qr[e])) out[e] = [...(out[e] ?? []), ...(qr[e] as Json[])];
        }
      }
      return out;
    },
  };
  return client;
}
