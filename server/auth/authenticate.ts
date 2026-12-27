import { isGrokBridge, isRestrictedToken } from '../access/dedicated-scopes';
import type { RequestHandler } from 'express';
import { and, eq, gt, isNull, or } from 'drizzle-orm';
import { apiTokens } from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { sha256 } from '../lib/crypto';
import { forbidden, unauthorized } from '../lib/http';
import { loadPrincipal } from '../access/permissions';
import { readSession } from './sessions';
import { readDeviceSession } from '../missioncontrol/devices';

export const TOKEN_PREFIX = 'ptos_';

/** Sets req.principal from a session cookie, a bot bearer token or a Mission Control device cookie. Never rejects by itself. */
export function authenticate(db: Db): RequestHandler {
  return async (req, res, next) => {
    try {
      const authz = req.headers.authorization;
      if (authz?.startsWith('Bearer ')) {
        const token = authz.slice(7).trim();
        if (!token.startsWith(TOKEN_PREFIX)) return next(unauthorized('Unknown token.'));
        const [t] = await db
          .select()
          .from(apiTokens)
          .where(
            and(
              eq(apiTokens.tokenHash, sha256(token)),
              isNull(apiTokens.revokedAt),
              or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, new Date())),
            ),
          );
        if (!t) return next(unauthorized('This token is not valid.'));
        // A dedicated MCP token cannot inherit its owner's access on any regular API route.
        if (isRestrictedToken(t.scopes) && (req.baseUrl !== '/mcp' || (t.scopes.length !== 1 && !isGrokBridge(t.scopes)))) return next(forbidden());
        const p = await loadPrincipal(db, t.userId, 'token');
        if (!p) return next(unauthorized('The user behind this token is inactive.'));
        p.scopes = t.scopes;
        p.tokenName = t.name;
        p.tokenId = t.id;
        req.principal = p;
        // A passive MCP reconnect must not make an idle bot appear active.
        const watching = req.baseUrl === '/mcp' && req.method === 'GET';
        if (!watching && (!t.lastUsedAt || Date.now() - t.lastUsedAt.getTime() > 60_000)) {
          await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, t.id));
        }
        return next();
      }
      const s = await readSession(db, req, res);
      if (s) {
        req.sessionId = s.id;
        const p = await loadPrincipal(db, s.userId, 'session');
        if (p) req.principal = p;
      }
      // A Mission Control screen (D-30b) signs in with its own device cookie; a person's session wins.
      if (!req.principal) {
        const d = await readDeviceSession(db, req, res);
        if (d) req.principal = d;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Blocks cross-site form posts against cookie sessions: a state-changing request must come from
 * this app's own origin. Bearer-token requests are exempt (no cookies involved).
 */
export const sameOrigin: RequestHandler = (req, _res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.headers.authorization?.startsWith('Bearer ')) return next();
  const origin = req.headers.origin;
  if (!origin) {
    // Browsers always send Origin on cross-site POSTs; a missing Origin means a non-browser client.
    return env().NODE_ENV === 'production' ? next(forbidden('Missing Origin header.')) : next();
  }
  const host = req.headers['x-forwarded-host'] ?? req.headers.host;
  const allowed = new Set<string>();
  if (host) allowed.add(`https://${host}`).add(`http://${host}`);
  const appUrl = env().APP_URL;
  if (appUrl) allowed.add(new URL(appUrl).origin);
  if (!allowed.has(origin)) return next(forbidden('Cross-site request blocked.'));
  next();
};
