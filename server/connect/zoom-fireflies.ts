// Shared transport for the two Connect providers. Callers supply only fixed API
// endpoints. Provider bodies, titles, tokens and URLs never go into an error.
import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { HttpError } from '../lib/http';
import { sha256 } from '../lib/crypto';

export class ConnectProviderError extends HttpError {
  constructor(message: string, readonly uncertain = false, status = 409) {
    super(status, message, uncertain ? 'connect_result_unknown' : 'connect_provider');
  }
}

type Transport = (url: string, init: RequestInit) => Promise<Response>;
let stub: Transport | null = null;
export function setConnectFetch(testDouble: Transport | null) {
  if (env().NODE_ENV !== 'test') throw new Error('Connect test transport is unavailable.');
  stub = testDouble;
}

export function requireProvider(write: boolean) {
  const e = env();
  if (e.CONNECT_TEST_PROVIDERS === '1' || (e.NODE_ENV !== 'production' && !stub) ||
    (e.VERCEL_ENV && e.VERCEL_ENV !== 'production') || (write && !outboundEnabled())) {
    throw new ConnectProviderError('Live provider access is disabled for this action.');
  }
}

type Operation = 'zoom' | 'list' | 'oauth' | 'create' | 'active' | 'invite' | 'pause';
// Use the conservative single-account limits. HTTP 429 and GraphQL cooldowns
// cover other applications drawing on the same provider quota.
const limits = {
  zoom: [4, 1], oauth: [4, 1], list: [2, 1],
  create: [100, 86400],
  active: [30, 60],
  invite: [3, 1200],
  pause: [10, 3600],
} as const;

function limited() {
  return new ConnectProviderError('The provider request limit was reached. Wait before checking again.', false, 429);
}

async function reserve(db: Db, op: Operation, owner: string) {
  const [limit, seconds] = limits[op];
  const bucket = 'connect:' + op + ':' + sha256(owner.trim().toLowerCase());
  // An atomic sliding window across serverless instances. Only attempt timestamps
  // and an opaque owner key are retained. No provider operation runs under a lock.
  const fresh = sql`t > now() - make_interval(secs => ${seconds})`;
  const result = await db.execute(sql`
    insert into core.connect_provider_limits as l (bucket, attempts) values (${bucket}, array[now()])
    on conflict (bucket) do update
    set attempts = array(select t from unnest(l.attempts) t where ${fresh}) || now()
    where (l.blocked_until is null or l.blocked_until <= now())
      and (select count(*) from unnest(l.attempts) t where ${fresh}) < ${limit}
    returning bucket`);
  if (!result.rows.length) throw limited();
  return bucket;
}

async function cooldown(db: Db, bucket: string, response: Response, epochMs?: number): Promise<never> {
  const after = response.headers.get('retry-after')?.trim();
  const delay = after && /^\d+$/.test(after) ? Number(after) : after ? (Date.parse(after) - Date.now()) / 1000 : NaN;
  const seconds = Math.max(Number.isFinite(delay) ? delay : 60, epochMs ? (epochMs - Date.now()) / 1000 : 0, 1);
  await db.execute(sql`update core.connect_provider_limits set blocked_until =
    greatest(blocked_until, now() + make_interval(secs => ${Math.ceil(seconds)})) where bucket = ${bucket}`);
  throw limited();
}

export async function requestProvider(
  db: Db, owner: string, operation: Operation, url: string, options: RequestInit,
  success: 200 | 201 | 204, write = false, beforeSend?: () => Promise<void>,
): Promise<unknown> {
  requireProvider(write);
  const bucket = await reserve(db, operation, owner);
  const zoom = ['oauth', 'list', 'zoom', 'create'].includes(operation);
  const name = zoom ? 'Zoom' : 'Fireflies';
  // Read consent again after the network preflight and the rate-limit reservation.
  // A failed check is a definite refusal. No provider write has begun.
  if (beforeSend) {
    try { await beforeSend(); }
    catch { throw new ConnectProviderError('Check recording consent and the current participants.'); }
  }
  try {
    const response = await (stub ?? fetch)(url, {
      ...options, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8_000),
    });
    if (response.status !== success) {
      await response.body?.cancel();
      if (response.status === 429) return cooldown(db, bucket, response);
      const unknown = write && (response.status < 400 || response.status === 408 || response.status >= 500);
      throw new ConnectProviderError(`${name} did not confirm the request. Check the host account.`, unknown);
    }
    if (success === 204) return null;
    const json: unknown = await response.json();
    if (!zoom && json && typeof json === 'object' && 'errors' in json && Array.isArray(json.errors)) {
      const throttled = json.errors.find(e => e?.extensions?.code === 'too_many_requests' || e?.code === 'too_many_requests');
      if (throttled) {
        const retryAfter = throttled.extensions?.metadata?.retryAfter;
        return cooldown(db, bucket, response, Number.isFinite(retryAfter) ? retryAfter : undefined);
      }
    }
    return json;
  } catch (error) {
    if (error instanceof ConnectProviderError) throw error;
    throw new ConnectProviderError(`${name} did not confirm the request. Check the provider before retrying.`, write);
  }
}
