// Admin → Automations (AUT-001..AUT-005), mounted at /api/automations. Every rule as "When … → then …" with its switch,
// its timing numbers (read from the business rules, where they are stored once), when it last ran or fired, and
// what it did recently. Admins in a signed-in session switch rules; project managers (Projects manage) may read the
// page. Activity lines never carry prices, costs or pay, so the page is safe for project managers.
import { Router } from 'express';
import { z } from 'zod';
import { AUTOMATION_RULES, automationRule, isAutomationRuleKey, type AutomationRuleView, type AutomationsView } from '@shared/automations';
import { automationRules } from '@shared/schema';
import { runsJobs } from '@shared/lifecycle';
import type { Db } from '../db';
import { outboundEnabled } from '../env';
import { forbidden, notFound, parseBody } from '../lib/http';
import { currentPrincipal, requireAdmin } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import { getBusinessRule } from '../rules/store';
import { webhookReady } from './grokbot';
import { recentFirings, setRuleSwitch } from './store';

const mayRead = (p: Principal) => p.via === 'session' && (p.isAdmin || runsJobs(p));

export async function automationsView(db: Db, p: Principal): Promise<AutomationsView> {
  const [stored, timing, recent] = await Promise.all([
    db.select().from(automationRules),
    getBusinessRule(db, 'orderTiming'),
    recentFirings(db, AUTOMATION_RULES.map((r) => r.key), 8),
  ]);
  const rules: AutomationRuleView[] = AUTOMATION_RULES.map((def) => {
    const row = stored.find((s) => s.key === def.key);
    const activity = recent.get(def.key) ?? [];
    const fired = activity.find((a) => a.status !== 'switched');
    let t: AutomationRuleView['timing'] = null;
    if (def.timing?.kind === 'orderTiming') {
      const days = timing[def.timing.field];
      t = { label: `${days} day${days === 1 ? '' : 's'} before the first install day`, field: def.timing.field, days };
    } else if (def.timing?.kind === 'fixed') t = { label: def.timing.text, field: null, days: null };
    return {
      key: def.key, title: def.title, when: def.when, then: def.then,
      enabled: row?.enabled ?? def.defaultEnabled, isDefault: row?.enabled == null, defaultEnabled: def.defaultEnabled,
      outbound: def.outbound, runs: def.runs, timing: t,
      changedBy: row?.updatedByName ?? null, changedAt: row?.updatedAt?.toISOString() ?? null,
      lastRunAt: row?.lastRunAt?.toISOString() ?? null, lastRunSummary: row?.lastRunSummary ?? null,
      lastFiredAt: fired ? fired.updatedAt.toISOString() : null,
      activity: activity.map((a) => ({ id: a.id, at: a.updatedAt.toISOString(), status: a.status, summary: a.summary, jobId: a.jobId, jobName: a.jobName, error: a.status === 'error' ? a.error : null })),
    };
  });
  return { rules, canEdit: p.isAdmin && p.via === 'session', outboundEnabled: outboundEnabled(), grokWebhookConfigured: webhookReady() };
}

export function automationsRoutes(db: Db) {
  const r = Router();

  r.get('/', async (req, res) => {
    const p = currentPrincipal(req);
    if (!mayRead(p)) throw forbidden('Automations are for admins and project managers.');
    res.json(await automationsView(db, p));
  });

  r.put('/:key', requireAdmin, async (req, res) => {
    const key = String(req.params.key);
    if (!isAutomationRuleKey(key)) throw notFound('No such automation.');
    const body = parseBody(z.object({ enabled: z.boolean() }), req);
    const p = currentPrincipal(req);
    const { before, after } = await setRuleSwitch(db, key, body.enabled, { id: p.userId, name: p.name });
    await audit(db, req, { module: 'core', action: 'automations.switched', entity: 'automation', entityId: key, before: { enabled: before }, after: { enabled: after, rule: automationRule(key).title } });
    res.json(await automationsView(db, p));
  });

  return r;
}
