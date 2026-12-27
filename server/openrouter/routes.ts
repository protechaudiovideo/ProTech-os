import './consultation-comparison';
import './estimate-test';
import { createHash } from 'node:crypto';
import { Router } from 'express';
import { parseCookie, stringifySetCookie } from 'cookie';
import { z } from 'zod';
import { routerModels } from '@shared/openrouter';
import { currentPrincipal, requireAdmin } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { env, isProduction } from '../env';
import { randomToken } from '../lib/crypto';
import { badRequest, parseBody } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { seal, unseal } from '../lib/seal';
import { registerTool } from '../platform/mcp';
import { productQuery, runLookup, runTests } from './research';
import {
  api,
  config,
  keySchema,
  refreshBalances,
  removeKey,
  routerStatus,
  saveSettings,
  settingsSchema,
} from './settings';

const test = {
  requestId: z.string().uuid(),
  models: z
    .array(z.enum(routerModels))
    .min(1)
    .max(2)
    .refine((m) => new Set(m).size === m.length)
    .optional(),
};
const lookup = { requestId: z.string().uuid(), query: productQuery };

registerTool({
  name: 'proposals_openrouter_status',
  module: 'proposals',
  access: 'read',
  strictInput: true,
  input: {},
  permitted: (p) => p.isAdmin,
  description:
    'Admin only. Read OpenRouter model assignments, saved balance check, monthly usage, reserved charges and recent public equipment research. No key, network requests or generation.',
  handler: (_, { db }) => routerStatus(db),
});
registerTool({
  name: 'proposals_openrouter_test',
  module: 'proposals',
  access: 'write',
  strictInput: true,
  input: test,
  permitted: (p) => p.isAdmin,
  description:
    'With explicit approval run a paid fixed formatting sample on one or two OpenRouter models. Reuse the requestId UUID on retry. No web search or customer data.',
  handler: ({ requestId, models }, { db }) => runTests(db, requestId, models),
});
registerTool({
  name: 'proposals_openrouter_research_product',
  module: 'proposals',
  access: 'write',
  strictInput: true,
  input: lookup,
  permitted: (p) => p.isAdmin,
  description:
    'Admin only. With explicit approval research one public equipment name or part number through OpenRouter web search. Returns cached research when available. Reuse the requestId UUID on retry. No customer information. Public pricing is advisory and requires review.',
  handler: async ({ requestId, query }, { db }) => ({
    run: await runLookup(db, { task: 'products', query, requestKey: 'lookup:' + requestId }),
  }),
});

const callback = '/api/admin/openrouter/callback';
const cookieName = 'pt_openrouter';
const cookie = (value: string) =>
  stringifySetCookie({
    name: cookieName,
    value,
    path: callback,
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction(),
    maxAge: value ? 600 : 0,
  });
type Grant = { sessionId: string; verifier: string; state: string; until: number };

export function openRouterRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);
  r.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  // @mcp proposals_openrouter_status
  r.get('/', async (_req, res) => {
    res.json(await routerStatus(db));
  });
  // @mcp skip Key material and spending authority are entered through a signed-in admin session.
  r.put('/', async (req, res) => {
    const { settings, apiKey } = parseBody(
      z.strictObject({ settings: settingsSchema, apiKey: keySchema.optional() }),
      req,
    );
    await rateLimit(db, 'openrouter:' + currentPrincipal(req).userId, 15, 60000);
    await saveSettings(db, settings, apiKey);
    await audit(db, req, {
      module: 'core',
      action: 'openrouter.settings',
      after: { settings, replacedKey: Boolean(apiKey) },
    });
    res.json(await routerStatus(db));
  });
  // @mcp skip Deleting a provider credential requires a signed-in admin session.
  r.delete('/', async (req, res) => {
    await removeKey(db);
    await audit(db, req, { module: 'core', action: 'openrouter.disconnect' });
    res.json(await routerStatus(db));
  });
  // @mcp skip Browser-only refresh of a provider balance. The saved balance is exposed in proposals_openrouter_status.
  r.post('/check', async (req, res) => {
    await rateLimit(db, 'openrouter:' + currentPrincipal(req).userId, 15, 60000);
    await refreshBalances(db);
    await audit(db, req, { module: 'core', action: 'openrouter.check' });
    res.json(await routerStatus(db));
  });
  // @mcp proposals_openrouter_test
  r.post('/test', async (req, res) => {
    const { requestId, models } = parseBody(z.strictObject(test), req);
    await audit(db, req, { module: 'core', action: 'openrouter.test', after: { requestId, models } });
    res.json(await runTests(db, requestId, models));
  });
  // @mcp proposals_openrouter_research_product
  r.post('/research', async (req, res) => {
    const { query, requestId } = parseBody(z.strictObject(lookup), req);
    await audit(db, req, { module: 'core', action: 'openrouter.research', after: { requestId } });
    res.json({ run: await runLookup(db, { task: 'products', query, requestKey: 'lookup:' + requestId }) });
  });
  // @mcp skip OAuth requires a signed-in admin's browser cookie and provider consent.
  r.post('/connect', async (req, res) => {
    await rateLimit(db, 'openrouter:' + currentPrincipal(req).userId, 15, 60000);
    const base = env().APP_URL ?? (isProduction() ? null : 'http://' + req.headers.host);
    if (!base || !req.sessionId) throw badRequest('Configure the app URL before connecting OpenRouter.');
    const verifier = randomToken(48);
    const state = randomToken();
    const auth = new URL('https://openrouter.ai/auth');
    auth.search = new URLSearchParams({
      callback_url: new URL(callback, base).href,
      state,
      limit: '25',
      key_label: 'ProTech OS',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString();
    res.set('Set-Cookie', cookie(seal({ sessionId: req.sessionId, verifier, state, until: Date.now() + 600000 })));
    res.json({ url: auth.href });
  });
  // @mcp skip Only the OAuth provider's browser callback may exchange the single-use code.
  r.get('/callback', async (req, res) => {
    const redirect = '/admin/integrations?section=openrouter&connection=';
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Set-Cookie', cookie(''));
    try {
      const grant = unseal<Grant | null>(parseCookie(req.headers.cookie ?? '')[cookieName], null);
      const code = z.string().min(1).max(1024).parse(req.query.code);
      if (
        !grant ||
        grant.until < Date.now() ||
        grant.state !== req.query.state ||
        grant.sessionId !== req.sessionId
      )
        throw badRequest('Expired OpenRouter connection.');
      const response = await fetch(api + '/auth/keys', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, code_verifier: grant.verifier, code_challenge_method: 'S256' }),
      });
      if (!response.ok) throw badRequest('OpenRouter authorization failed.');
      const key = keySchema.parse((await response.json()).key);
      const { settings } = await config(db);
      await saveSettings(db, { ...settings, enabled: true }, key);
      await audit(db, req, { module: 'core', action: 'openrouter.connect' });
      res.redirect(redirect + 'success');
    } catch {
      res.redirect(redirect + 'error');
    }
  });
  return r;
}
