import type { Context, MiddlewareHandler } from 'hono';
import type { ZodType } from 'zod';
import type { AppContext, Principal } from '../context';
import { AppError, forbidden, fromZod, tooLarge, unauthorized, unsupportedMedia, badRequest } from './errors';

export type AppEnv = {
  Bindings: BridgeEnv;
  Variables: {
    ctx: AppContext;
    principal: Principal | null;
  };
};

export type C = Context<AppEnv>;

export function principalOf(c: C): Principal | null {
  return c.get('principal');
}

/** Browser/owner endpoints: any signed-in session. Agent-only API tokens are refused. */
export function requireOwner(c: C): Principal {
  const p = c.get('principal');
  if (!p) throw unauthorized();
  if (!p.scopes.includes('owner')) throw forbidden('This API token is limited to the agent tools (POST /mcp and /api/agent).', 'insufficient_scope');
  return p;
}

/** Agent endpoints: an agent-scoped API token or a signed-in owner session. */
export function requireAgent(c: C): Principal {
  const p = c.get('principal');
  if (!p) throw unauthorized('Send Authorization: Bearer <Fieldline agent token>, or sign in.');
  if (!p.scopes.includes('agent')) throw forbidden('This credential cannot use the agent tools.', 'insufficient_scope');
  return p;
}

export type BridgeEnv = { principal: Principal | null };

/**
 * ProTech OS signs people in (D-07) and checks the Proposals module level before a request reaches here
 * (server/proposals/index.ts). The bridge passes the resulting principal in as the Hono env, and the
 * same-origin check is ProTech OS's own.
 */
export function authenticate(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    c.set('principal', (c.env as BridgeEnv | undefined)?.principal ?? null);
    await next();
  };
}

/** Rejects bodies over `max` bytes (Content-Length and streamed). */
export function limitBody(max: number): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const len = c.req.header('content-length');
    if (len && Number(len) > max) throw tooLarge(`The request body exceeds ${Math.round(max / 1024)} KB.`);
    await next();
  };
}

/** Reads a JSON body (415 for other media types, 400 for malformed JSON) and validates it when a schema is given. */
export async function readJson<T = unknown>(c: C, schema?: ZodType<T>, maxBytes = 1_000_000): Promise<T> {
  const ct = (c.req.header('content-type') ?? '').toLowerCase();
  if (!ct.startsWith('application/json')) throw unsupportedMedia();
  const raw = await c.req.raw.arrayBuffer();
  if (raw.byteLength > maxBytes) throw tooLarge(`The request body exceeds ${Math.round(maxBytes / 1024)} KB.`);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw badRequest('The request body is not valid JSON.', 'invalid_json');
  }
  if (!schema) return body as T;
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw fromZod(parsed.error);
  return parsed.data;
}

export function errorBody(err: AppError) {
  const { issues, currentRevision, retryable, ...rest } = err.extra;
  const safeExtra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) if (['currentFingerprint', 'projectId', 'field'].includes(k)) safeExtra[k] = v;
  return {
    error: {
      code: err.code,
      message: err.message,
      ...(issues ? { issues } : {}),
      ...(currentRevision !== undefined ? { currentRevision } : {}),
      ...(retryable !== undefined ? { retryable } : {}),
      ...safeExtra,
    },
  };
}

/** Simple fixed-window in-memory rate limiter (per process). */
export function createRateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; reset: number }>();
  return (key: string, now = Date.now()): boolean => {
    const h = hits.get(key);
    if (!h || h.reset <= now) {
      hits.set(key, { count: 1, reset: now + windowMs });
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
      return true;
    }
    h.count++;
    return h.count <= limit;
  };
}

export function clientIp(c: C): string {
  const ctx = c.get('ctx');
  if (ctx.config.trustProxy) {
    const fwd = c.req.header('x-forwarded-for');
    if (fwd) return fwd.split(',')[0].trim();
  }
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  return env?.incoming?.socket?.remoteAddress ?? 'unknown';
}
