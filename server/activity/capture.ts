import { AsyncLocalStorage } from 'node:async_hooks';
import type { Request, RequestHandler } from 'express';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import type { Db } from '../db';

// Authentication happens on several routers, sometimes after the request body
// has been read. Look up the principal at the write, never trust request data.
const activityRequest = new AsyncLocalStorage<Request>();
export const activityContext: RequestHandler = (req, _res, next) => activityRequest.run(req, next);

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const write = /^\s*(?:insert|update|delete|merge|with)\b/i;

function statement(text: string) {
  if (!write.test(text)) return text;
  const actor = activityRequest.getStore()?.principal;
  const kind = actor?.via === 'token' ? 'bot' : actor?.via === 'device' ? 'device' : 'user';
  const id = actor?.via === 'token' ? actor.tokenId : actor?.via === 'device' ? actor.deviceId : actor?.userId;
  // Only a validated identifier goes on the wire. No session state to leak
  // across a reused connection, no extra round trip, no SQL value rewriting.
  const marker = id && uuid.test(id) ? kind + ':' + id : 'system';
  return '/*pt-activity:' + marker + '*/ ' + text;
}

function attributed(query: unknown) {
  if (typeof query === 'string') return statement(query);
  // Named prepared statements reuse their first SQL text. Never pin one user
  // to every execution. These and low-level streams retain system attribution.
  if (!query || typeof query !== 'object' || 'submit' in query || ('name' in query && query.name)
      || !('text' in query) || typeof query.text !== 'string') return query;
  const text = statement(query.text);
  return text === query.text ? query : { ...query, text };
}

// pg.Pool can dispatch a queued query from the previous borrower's async
// context. Stamp before queuing. A checked-out client also needs to handle
// transactions directly. The comment prefix makes that second pass a no-op.
const intercept: ProxyHandler<pg.Client['query']> = {
  apply(target, receiver, args) {
    args[0] = attributed(args[0]);
    return Reflect.apply(target, receiver, args);
  },
};
class ActivityClient extends pg.Client {
  override query = new Proxy(super.query, intercept);
}
export class ActivityPool extends pg.Pool {
  constructor(options: pg.PoolConfig) {
    super({ ...options, Client: ActivityClient });
  }
  override query = new Proxy(super.query, intercept);
}

/** The daily cleanup job prunes this search projection only. Existing
 * audit, financial, signature and source records keep their own policies. */
export async function purgeExpiredActivity(db: Db) {
  return db.execute(sql`delete from core.app_activity where at < now() - interval '21 days'`);
}
