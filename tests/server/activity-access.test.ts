import { it, expect } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { Principal } from '../../server/access/permissions';
import type { Db } from '../../server/db';
import { activityAccess, findActivity } from '../../server/activity/search';
import { agentRestRoutes } from '../../server/platform/mcp';
import { MODULE_KEYS } from '../../shared/modules';
import { ACTIVITY_APPS } from '../../shared/activity';

const admin = { userId: '00000000-0000-4000-8000-000000000001', via: 'session', isAdmin: true,
  access: Object.fromEntries(MODULE_KEYS.map(k => [k,'manage'])) } as Principal;
const tech = { ...admin, isAdmin: false, access: { projects: 'edit', inventory: 'edit', photos:'view' } } as Principal;

it('covers every registered app, includes extra finance views, and separates private and shared history', () => {
  expect(ACTIVITY_APPS.map(a => a.key)).toEqual(expect.arrayContaining([...MODULE_KEYS,'payments','invoices','accounting','conduit']));
  expect(activityAccess(admin, 'all')).toBe('all');
  expect(activityAccess(tech, 'inventory')).toBe('own');
  expect(activityAccess(tech, 'conduit')).toBe('own');
  expect(activityAccess({ ...tech, access: { projects: 'manage' } }, 'projects')).toBe('app');
  for (const key of ['all','core','payments','photos','__proto__','crm']) expect(() => activityAccess(tech, key)).toThrow();
  expect(() => activityAccess({ ...admin, via: 'device' }, 'inventory')).toThrow();
});

it('requires a matching scope for bots, even on an admin token', async () => {
  const dialect = new PgDialect();
  const seen: unknown[][] = [];
  const db = { execute(q: Parameters<typeof dialect.sqlToQuery>[0]) {
    seen.push(dialect.sqlToQuery(q).params);
    return { rows: [] };
  } } as unknown as Db;
  const invoke = agentRestRoutes(db).stack.find(l => l.route?.path === '/tools/:name')!.route!.stack[0]!.handle as Function;
  const principal = { ...admin, via: 'token', scopes: ['core:read','inventory:read'] };
  const call = async (body: object) => invoke({ principal, params: { name: 'core_search_activity' }, body }, { json() {} });
  for (const module of ['all','core','payments','projects','photos']) await expect(call({ module })).rejects.toThrow();
  for (const args of [{ days: 22 },{ cursor:'bad' },{ userId:'someone' }]) await expect(call({ module:'inventory', ...args })).rejects.toThrow();
  expect(seen).toHaveLength(0);
  await call({ module:'inventory', actor:'Mike' });
  expect(seen[0]).toContain('Mike');
  await findActivity(db, tech, { module:'projects', q:'%_', action:'delete' });
  expect(seen[1]).toEqual([21,'projects',tech.userId,'delete','%_']);
});
