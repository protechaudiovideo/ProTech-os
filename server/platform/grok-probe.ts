// One admin-triggered proof of webhook → GrokBot → MCP. No shared outbox,
// payroll/fulfilment webhook, delivery switch or business action participates.
import { Router, type Request } from 'express';
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { apiTokens, auditLog, users } from '@shared/schema';
import { requireAdmin } from '../access/middleware';
import { canSignIn } from '../auth/invite-acceptance';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { env } from '../env';
import { randomToken, safeEqual, sha256 } from '../lib/crypto';
import { conflict, forbidden, HttpError, parseBody } from '../lib/http';
import { registerTool } from './mcp';

const hostname = 'os.protechaudiovideo.com';
const entity = 'grok_connection_probe';
const windowMs = 10 * 60_000;
const lock = sql`select pg_advisory_xact_lock(hashtextextended(${entity}, 74))`;

function isLiveEnvironment() {
  return env().VERCEL_ENV === 'production' && env().APP_URL?.replace(/\/$/, '') === 'https://' + hostname;
}

function live(req: Request) {
  return isLiveEnvironment() && req.hostname === hostname;
}

function destination() {
  const url = process.env.GROK_PROBE_URL?.trim();
  const key = process.env.GROK_PROBE_KEY?.trim();
  if (!url || !key || /\s/.test(key) || key.startsWith('ptos_')) return null;
  try {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.username || target.password || target.search || target.hash ||
        target.port || target.hostname !== 'api2.cursor.sh' || target.pathname==='/') return null;
    return { url: target.href, key };
  } catch {
    return null;
  }
}

// Reject ambiguous credentials. Bind the test to the exact credential at send time
// so revoking and replacing it cannot make an old callback succeed.
async function dedicatedToken(db: Db) {
  const matches = await db.select({
    id: apiTokens.id, scopes: apiTokens.scopes, isActive: users.isActive,
    authMethod: users.authMethod, inviteAcceptedAt: users.inviteAcceptedAt,
  }).from(apiTokens).innerJoin(users, eq(users.id, apiTokens.userId))
    .where(and(sql`'bridge:read' = any(${apiTokens.scopes})`, isNull(apiTokens.revokedAt),
      or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, new Date())))).limit(2);
  const first = matches[0];
  return matches.length === 1 && first && canSignIn(first) && first.scopes.length === 1
    && first.scopes[0] === 'bridge:read' ? first.id : null;
}

async function latest(db: Db) {
  const [row] = await db.select({
    id: auditLog.entityId, at: auditLog.at, evidence: auditLog.after,
  }).from(auditLog).where(and(eq(auditLog.entity, entity), eq(auditLog.action, 'probe.sent')))
    .orderBy(desc(auditLog.at)).limit(1);
  if (!row?.id) return null;
  const events = await db.select({ action: auditLog.action, at: auditLog.at }).from(auditLog)
    .where(and(eq(auditLog.entity, entity), eq(auditLog.entityId, row.id)));
  const at = (event: string) => events.find(e => e.action === event)?.at.toISOString() ?? null;
  const expiresAt = new Date(row.at.getTime() + windowMs).toISOString();
  return {
    id: row.id, evidence: row.evidence as { credential: string; destination: string },
    sentAt: row.at.toISOString(), acceptedAt: at('probe.accepted'), failedAt: at('probe.failed'),
    confirmedAt: at('probe.confirmed'), expiresAt,
  };
}

function fingerprint(target: { url: string; key: string }) {
  return sha256(JSON.stringify([target.url, target.key]));
}

async function proof(active: boolean, db: Db) {
  const target = destination();
  const credential = active ? await dedicatedToken(db) : null;
  const last = active ? await latest(db) : null;
  // Never display an old receipt for a different credential or URL.
  const current = last && target && credential && last.evidence.destination === fingerprint(target)
    && last.evidence.credential === sha256(credential) ? last : null;
  return { target, credential, last, current };
}

// Server-only, for reviewed release delivery. Expiry limits nonce redemption,
// while a recorded receipt stays valid until the next check or a credential change.
export async function verifiedGrokTarget(db: Db) {
  if (!isLiveEnvironment()) return null;
  const { current, target } = await proof(true, db);
  return current?.confirmedAt && current.acceptedAt ? target : null;
}

async function status(req: Request, db: Db) {
  const active = live(req);
  const { target, credential, last, current } = await proof(active, db);
  return {
    live: active, configured: active && !!target, tokenReady: !!credential,
    sentAt: current?.sentAt ?? null, acceptedAt: current?.acceptedAt ?? null,
    confirmedAt: current?.confirmedAt ?? null, failedAt: current?.failedAt ?? null,
    expiresAt: current?.expiresAt ?? null,
    retryAt: last && Date.parse(last.expiresAt) > Date.now() ? last.expiresAt : null,
  };
}

async function send(target: { url: string; key: string }, payload: {type:'os_connection_check';nonce:string}|{type:'os_release';id:string}) {
  try {
    const response = await fetch(target.url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: 'Bearer ' + target.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

export async function sendBridgeRelease(db:Db, id:string) {
  const target=await verifiedGrokTarget(db);
  return target ? send(target,{type:'os_release',id}) : false;
}

export function grokProbeRoutes(db: Db) {
  const router = Router();
  router.use(requireAdmin, (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  router.get('/', async (req, res) => { res.json(await status(req, db)); });
  router.post('/', async (req, res) => {
    if (!live(req)) throw forbidden('Only the live site can send a connection check.');
    parseBody(z.object({}).strict(), req);
    const target = destination();
    if (!target) throw conflict('Configure the dedicated connection check first.');
    const nonce = randomToken();
    const entityId = sha256(nonce);
    // Claim before the network call. Even a timeout may follow acceptance.
    await db.transaction(async tx => {
      await tx.execute(lock);
      const previous = await latest(tx);
      if (previous && Date.parse(previous.expiresAt) > Date.now()) {
        throw new HttpError(429, 'Wait for the current ten-minute check to expire.');
      }
      const id = await dedicatedToken(tx);
      if (!id) throw conflict('A single dedicated connection check token with only bridge:read is required.');
      await audit(tx, req, { module: 'core', entity, entityId, action: 'probe.sent',
        after: { credential: sha256(id), destination: fingerprint(target) } });
    });
    const accepted = await send(target, {type:'os_connection_check',nonce});
    await audit(db, req, { module: 'core', entity, entityId, action: accepted ? 'probe.accepted' : 'probe.failed' });
    res.json(await status(req, db));
  });
  return router;
}

registerTool({
  name: 'core_connection_check', module: 'core', access: 'read',
  description: 'Verify the one-time nonce from a ProTech OS test webhook. Records only a receipt. No operational action.',
  input: { nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/) },
  async handler({ nonce }, { req, principal, db }) {
    const target = destination();
    const id = principal.tokenId;
    if (!live(req) || !target || req.baseUrl !== '/mcp' || principal.via !== 'token' || !id ||
        principal.scopes?.length !== 1 || principal.scopes[0] !== 'bridge:read') {
      throw forbidden();
    }
    // A REST mirror call, a replay, or a 2xx from the receiver cannot stand in for MCP proof.
    try {
      return await db.transaction(async tx => {
        await tx.execute(lock);
        const last = await latest(tx);
        if (!last || last.confirmedAt || Date.parse(last.expiresAt) <= Date.now() ||
            !safeEqual(last.id, sha256(nonce)) || last.evidence.credential !== sha256(id) ||
            last.evidence.destination !== fingerprint(target) || await dedicatedToken(tx) !== id) throw forbidden();
        await audit(tx, req, { module: 'core', entity, entityId: last.id, action: 'probe.confirmed' });
        return { confirmed: true };
      });
    } catch {
      throw forbidden('No matching active connection check.');
    }
  },
});
