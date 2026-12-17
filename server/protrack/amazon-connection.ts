// Only US Amazon Business buyer reports. The app ID for consent and the Login
// with Amazon client ID for token exchange are separate Amazon identifiers.
import { Router } from 'express';
import { and, eq, gt, lt } from 'drizzle-orm';
import { amazonBusinessConnection as grants, oauthStates as states } from '@shared/schema';
import { requireAdmin } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { env } from '../env';
import { randomToken, sha256 } from '../lib/crypto';
import { badRequest } from '../lib/http';
import { seal, unseal } from '../lib/seal';
import { AmazonReportError, fetchAmazonShipments, type AmazonReportCredentials } from './amazon-reports';
import { recordCheck } from './monitoring';

const purpose = 'amazon_business_reports';
const callback = '/api/admin/health/amazon/callback';
const client = () => ({
  clientId: process.env.AMAZON_BUSINESS_CLIENT_ID?.trim() || '',
  clientSecret: process.env.AMAZON_BUSINESS_CLIENT_SECRET?.trim() || '',
});

function configuration() {
  const { APP_URL, DATA_ENCRYPTION_KEY } = env();
  const appId = process.env.AMAZON_BUSINESS_APP_ID?.trim();
  const { clientId, clientSecret } = client();
  if (!APP_URL || !appId || !clientId || !clientSecret ||
      Buffer.from(DATA_ENCRYPTION_KEY ?? '', 'base64').length !== 32) return null;
  const url = new URL(APP_URL);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  return { appId, clientId, clientSecret, redirectUri: url.origin + callback };
}

export const canAuthorizeAmazon = () => !!configuration();
type Grant = { clientId: string; appId: string; redirectUri: string; refreshToken: string };

export async function amazonCredentials(db: Db): Promise<AmazonReportCredentials | null> {
  const keys = client();
  if (!keys.clientId || !keys.clientSecret) return null;
  const config = configuration();
  if (config) {
    const [saved] = await db.select({ token: grants.tokenSealed }).from(grants).where(eq(grants.id, 'company'));
    if (saved) {
      const g = unseal<Grant | null>(saved.token, null);
      if (!g?.refreshToken || g.clientId !== config.clientId || g.redirectUri !== config.redirectUri ||
          g.appId !== config.appId) throw new AmazonReportError('configuration');
      return { ...keys, refreshToken: g.refreshToken };
    }
  }
  // Retain existing server-provisioned installations without a portal app ID.
  const refreshToken = process.env.AMAZON_BUSINESS_REFRESH_TOKEN?.trim();
  return refreshToken ? { ...keys, refreshToken } : null;
}

async function probe(keys: AmazonReportCredentials) {
  const end = new Date();
  const rows = await fetchAmazonShipments(keys, {
    start: new Date(end.getTime() - 14 * 86400000), end, signal: AbortSignal.timeout(20_000),
  });
  const packages = rows.reduce((n,r) => n + r.packages.length, 0);
  return 'Both reports verified for the last 14 days. Shipments: ' + rows.length +
    '. Packages: ' + packages + '. No packages or alerts changed.';
}

export async function verifyAmazon(db: Db) {
  try {
    const keys = await amazonCredentials(db);
    if (!keys) return { ok: false, detail: 'Connect Amazon Business before verifying reports.' };
    const detail = await probe(keys);
    await recordCheck(db, 'reports:amazon', 'amazon-business', null, 15);
    return { ok: true, detail };
  } catch (err) {
    const failure = err instanceof AmazonReportError ? err.code : 'unavailable';
    await recordCheck(db, 'reports:amazon', 'amazon-business', failure, 15).catch(() => {});
    return { ok: false, detail: 'Amazon report verification failed (' + failure.replaceAll('_',' ') + '). No packages changed.' };
  }
}

export function amazonRoutes(db: Db) {
  const routes = Router();
  routes.use(requireAdmin);
  routes.post('/start', async (req, res) => {
    const config = configuration();
    if (!config || !req.sessionId) throw badRequest('Amazon Business authorization is unavailable.');
    const { appId, redirectUri, clientId } = config;
    const state = randomToken();
    await db.delete(states).where(and(eq(states.purpose, purpose), lt(states.expiresAt, new Date())));
    await db.insert(states).values({
      purpose, stateHash: sha256(state), userId: req.principal!.userId, redirectUri,
      nonce: sha256(req.sessionId), codeVerifier: sha256(JSON.stringify([appId, clientId])),
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });
    const url = new URL('https://www.amazon.com/b2b/abws/oauth');
    url.search = new URLSearchParams({ state, redirect_uri: redirectUri, applicationId: appId }).toString();
    res.json({ url: url.href });
  });
  routes.get('/callback', async (req, res) => {
    res.setHeader('Referrer-Policy', 'no-referrer');
    const finish = (result: 'expired'|'denied'|'failed'|'connected') => res.redirect('/admin/health?amazon=' + result);
    const config = configuration();
    const { state, code, error } = req.query;
    if (!config || !req.sessionId || typeof state !== 'string' || state.length !== 43) return finish('expired');
    const { appId, clientId, clientSecret, redirectUri } = config;
    const userId = req.principal!.userId;
    try {
      const [used] = await db.delete(states).where(and(
        eq(states.purpose, purpose), eq(states.stateHash, sha256(state)), eq(states.userId, userId),
        eq(states.nonce, sha256(req.sessionId)), eq(states.redirectUri, redirectUri),
        eq(states.codeVerifier, sha256(JSON.stringify([appId, clientId]))), gt(states.expiresAt, new Date()),
      )).returning({ key: states.purpose });
      if (!used) return finish('expired');
      if (error !== undefined || typeof code !== 'string' || !code || code.length > 8192) return finish('denied');

      const response = await fetch('https://api.amazon.com/auth/o2/token', {
        method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
        body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId,
          client_secret: clientSecret, redirect_uri: redirectUri }),
      });
      if (!response.ok) { await response.body?.cancel(); return finish('failed'); }
      const grant = await response.json();
      const refreshToken = grant?.refresh_token;
      if (typeof refreshToken !== 'string' || !refreshToken.trim()) return finish('failed');
      // Prove we can refresh and read BOTH reports before replacing a working grant.
      await probe({ clientId, clientSecret, refreshToken });
      const values = {
        tokenSealed: seal({ clientId, appId, redirectUri, refreshToken } satisfies Grant),
        connectedById: userId, connectedAt: new Date(),
      };
      await db.transaction(async tx => {
        await tx.insert(grants).values({ id: 'company', ...values })
          .onConflictDoUpdate({ target: grants.id, set: values });
        await recordCheck(tx, 'reports:amazon', 'amazon-business', null, 15);
        await audit(tx, req, { module: 'protrack', action: 'amazon.reports_connected' });
      });
      return finish('connected');
    } catch {
      // Provider errors can include secrets and the callback URL. Never echo them.
      return finish('failed');
    }
  });
  return routes;
}
