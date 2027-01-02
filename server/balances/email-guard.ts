import { Router, type RequestHandler } from 'express';
import { isSiteId } from '@shared/balances/types';
import { currentPrincipal, requireAdmin, requireModule } from '../access/middleware';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { partnerUsesGmail } from './config';

// Old tabs can still submit these requests. Reject them before credentials, leases,
// payment attempts or browsers are reached. No card or password data is needed.
export function emailGuard(_db: Db) {
  const router = Router();
  const emailOnly: RequestHandler = (req, res, next) => {
    if (!partnerUsesGmail()) return next('router'); // Local fake portal tests only.
    req.body = undefined;
    res.set('Cache-Control', 'no-store');
    next();
  };

  // @mcp skip Retired portal sign-in checks cannot be initiated by any caller.
  router.post('/credentials/:site/test', emailOnly, requireAdmin, req => {
    if (!isSiteId(req.params.site)) throw notFound('Unknown account.');
    throw badRequest('Account Balances uses Gmail. A portal login is no longer required.', 'email_only');
  });

  // @mcp skip Email estimates cannot authorize validation or payment.
  router.post('/sites/:site/pay', emailOnly, requireModule('balances', 'manage'), req => {
    if (currentPrincipal(req).via !== 'session') throw forbidden();
    if (!isSiteId(req.params.site)) throw notFound('Unknown account.');
    throw conflict('Email balances are estimates. Portal validation and payment are unavailable in Account Balances.', 'email_only');
  });
  return router;
}
