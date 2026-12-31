import { Router } from 'express';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { ACTIVITY_APPS, type ActivityPageData, type AppChange } from '@shared/activity';
import { atLeast } from '@shared/modules';
import { currentPrincipal, hasScope } from '../access/middleware';
import { canReadFinances } from '../access/financial-activity';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { badRequest, forbidden } from '../lib/http';
import { registerTool } from '../platform/mcp';

const fields = {
  module: z.string().min(1).max(48).describe('App key. Only administrator sessions may use all.'),
  q: z.string().trim().max(120).optional(),
  actor: z.string().trim().max(80).optional(),
  source: z.enum(['user', 'bot', 'system', 'device']).optional(),
  action: z.enum(['create','update','delete']).optional(),
  days: z.coerce.number().int().min(1).max(21).optional(),
  record: z.string().min(1).max(160).optional(),
  cursor: z.string().max(90).refine(value => {
    const [date, id, ...rest] = value.split('|');
    return !rest.length && z.string().datetime().safeParse(date).success && z.string().uuid().safeParse(id).success;
  }).optional(),
};
const search = z.object(fields).strict();
type Filters = z.infer<typeof search>;

// Never turn a core:read token into a report on other apps. In apps with per-record
// boundaries limit staff to their own changes, even when they can open the app.
export function activityAccess(p: Principal, key: string): ActivityPageData['visibility'] {
  if (p.via === 'device') throw forbidden();
  if (key === 'all' && p.isAdmin && p.via === 'session') return 'all';
  const app = ACTIVITY_APPS.find(a => a.key === key);
  if (!app) throw forbidden();
  if (key === 'core') {
    if (!p.isAdmin || p.via !== 'session') throw forbidden();
    return 'app';
  }
  const has = (name: string) => atLeast(p.access[name] ?? 'none', 'view') && hasScope(p, name, 'view');
  if (!has(app.permission) || (key === 'photos' && !has('crm')) ||
      (app.permission === 'balances' && !canReadFinances(p))) throw forbidden();
  if (p.isAdmin || (p.access[app.permission] === 'manage' &&
      ['inventory','projects','protrack','conduit'].includes(key))) return 'app';
  return 'own';
}

function contains(column: SQL, value: string) {
  // Substrings, including literal % and _ characters.
  return sql`strpos(lower(${column}), lower(${value}::text)) > 0`;
}

export async function findActivity(db: Db, p: Principal, f: Filters): Promise<ActivityPageData> {
  const visibility = activityAccess(p, f.module);
  const conditions = [sql`at >= now() - make_interval(days => ${f.days ?? 21}::int)`, sql`at <= now()`];
  if (visibility !== 'all') conditions.push(sql`module = ${f.module}`);
  if (visibility === 'own') conditions.push(sql`actor_user_id = ${p.userId}::uuid`);
  if (f.source) conditions.push(sql`actor_kind = ${f.source}`);
  if (f.actor) conditions.push(contains(sql`actor_label`, f.actor));
  if (f.action) conditions.push(sql`action = ${f.action}`);
  if (f.record) conditions.push(sql`entity_id = ${f.record}`);
  if (f.q) conditions.push(contains(sql`concat_ws(' ', actor_label, label, replace(entity, '_', ' '), entity_id,
    action, module, replace(changes::text, '_', ' '))`, f.q));
  if (f.cursor) {
    const [at, id] = f.cursor.split('|');
    conditions.push(sql`(at, id) < (${at}::timestamptz, ${id}::uuid)`);
  }
  const { rows } = await db.execute<AppChange & Record<string, unknown>>(sql`
    select id, to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,
      module, entity, entity_id as "entityId", action, label, actor_label as actor, actor_kind as "actorKind", changes
    from core.app_activity where ${sql.join(conditions, sql` and `)}
    order by at desc, id desc limit 51`);
  const items = rows.slice(0, 50);
  const last = items.at(-1);
  return { visibility, items, next: rows.length > items.length && last ? last.at + '|' + last.id : null };
}

export function activityRoutes(db: Db) {
  const router = Router();
  // @mcp core_search_activity
  router.get('/', async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden('Use core_search_activity with a scoped token.');
    const input = search.safeParse(req.query);
    if (!input.success) throw badRequest('Check your activity filters.');
    res.set('Cache-Control', 'private, no-store').json(await findActivity(db, p, input.data));
  });
  return router;
}

registerTool({
  name: 'core_search_activity', module: 'core', access: 'read', strictInput: true,
  description: 'Search saved changes from the last 21 days in one app. Requires core:read and the matching app scope. Use actor, action, source, record ID or a literal search term. Follow next with cursor and the same filters. Returns safe changes only. No notification history.',
  input: fields,
  handler: (input, { db, principal }) => findActivity(db, principal, input),
});
