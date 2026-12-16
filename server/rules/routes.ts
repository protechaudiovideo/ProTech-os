// Admin → Business rules (SPN-030..033). Everyone signed in may read the rules they are allowed to see;
// only an admin in a signed-in session (never a bot token) may change them, and every change is audited.
import { Router } from 'express';
import { BUSINESS_RULE_SCHEMAS, isBusinessRuleKey } from '@shared/business-rules';
import type { Db } from '../db';
import { badRequest, notFound, parseBody } from '../lib/http';
import { currentPrincipal, requireAdmin } from '../access/middleware';
import { audit } from '../core/audit';
import { getBusinessRulesWithMeta, resetBusinessRule, saveBusinessRule, seesMoneyRules, visibleRules } from './store';

export function businessRulesRoutes(db: Db) {
  const r = Router();

  r.get('/', async (req, res) => {
    const p = currentPrincipal(req);
    const { rules, meta } = await getBusinessRulesWithMeta(db);
    res.json({ rules: visibleRules(rules, p), meta, canEdit: p.isAdmin && p.via === 'session', limited: !seesMoneyRules(p) });
  });

  r.put('/:key', requireAdmin, async (req, res) => {
    const key = String(req.params.key);
    if (!isBusinessRuleKey(key)) throw notFound('No such business rule.');
    const value = parseBody(BUSINESS_RULE_SCHEMAS[key] as never, req);
    const p = currentPrincipal(req);
    const { before, after } = await saveBusinessRule(db, key, value as never, p.userId);
    await audit(db, req, { module: 'core', action: 'business_rules.updated', entity: 'business_rule', entityId: key, before, after });
    res.json({ key, value: after });
  });

  r.delete('/:key', requireAdmin, async (req, res) => {
    const key = String(req.params.key);
    if (!isBusinessRuleKey(key)) throw notFound('No such business rule.');
    const { rules } = await getBusinessRulesWithMeta(db);
    await resetBusinessRule(db, key);
    await audit(db, req, { module: 'core', action: 'business_rules.reset', entity: 'business_rule', entityId: key, before: rules[key] });
    res.json({ ok: true });
  });

  r.use((_req, _res, next) => next(badRequest('Unknown business rules request.')));
  return r;
}
