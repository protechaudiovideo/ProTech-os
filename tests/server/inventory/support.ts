// Shared set-up for the Inventory app's ported integration scripts (tests/server/inventory/*.test.ts).
// The original tsx scripts ran against the Replit dev DB with the app's own MCP server and tokens; here they
// run on the ProTech OS test database, with ProTech OS users and bot tokens and the inventory_* tools.
import request from 'supertest';
import { expect } from 'vitest';
import { resetInventoryApp, internalBase } from '../../../server/inventory';
import { internalProjectsKey } from '../../../server/inventory/projects-key';
import { pool } from '../../../server/inventory/db';
import { app, createUser, loggedIn, resetDb } from '../helpers';

export { pool };

/** Empties the database and makes the Inventory sub-app re-seed its default locations before the test reads them. */
export async function resetInventory() {
  await resetDb();
  resetInventoryApp();
  // The sub-app seeds on first use: any request through the private server builds it.
  const r = await receiver('/api/integrations/projects/reserved-notes?itemIds=seed');
  expect(r.status).toBe(200);
}

/** The Projects receiver as the Projects module reaches it: the private 127.0.0.1 server and its in-process key. */
export async function receiver(path: string, body?: unknown, opts: { key?: string | null; method?: string; headers?: Record<string, string> } = {}) {
  const key = opts.key === undefined ? internalProjectsKey() : opts.key;
  return fetch((await internalBase()) + path, {
    method: opts.method ?? (body === undefined ? 'GET' : 'POST'),
    redirect: 'manual',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(key === null ? {} : { 'x-api-key': key }),
      ...opts.headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

export type InventoryRole = 'admin' | 'technician' | 'viewer';
// ProTech OS role whose Inventory level maps to each of the app's roles (server/inventory/protech-auth.ts).
const ROLE_FOR: Record<InventoryRole, string> = { admin: 'admin', technician: 'technician', viewer: 'virtual_assistant' };

let minterCount = 0;
/** A ProTech OS user with the given Inventory role and a bot token with both inventory scopes. */
export async function botUser(role: InventoryRole, name: string, opts: { password?: string } = {}) {
  const tag = Math.random().toString(36).slice(2, 10);
  const user = await createUser({ email: `${role}-${tag}@inventory-test.invalid`, name, role: ROLE_FOR[role], password: opts.password });
  const minterEmail = `minter-${++minterCount}-${tag}@inventory-test.invalid`;
  await createUser({ email: minterEmail, role: 'admin' });
  const admin = await loggedIn(minterEmail);
  const minted = await admin.post('/api/admin/tokens').send({ name, userId: user.id, scopes: ['inventory:read', 'inventory:write'] });
  expect(minted.status, JSON.stringify(minted.body)).toBe(201);
  return { user, token: minted.body.token as string };
}

/** Calls inventory_<name> on the ProTech OS tool endpoint (the REST mirror of /mcp) and returns its result. */
export async function tool(token: string, name: string, args: object) {
  const r = await request(app).post(`/api/agent/tools/inventory_${name}`).set('Authorization', `Bearer ${token}`).send(args);
  expect(r.status, `inventory_${name}: ${JSON.stringify(r.body)}`).toBe(200);
  return r.body.result;
}

export async function toolNames(token: string): Promise<string[]> {
  const r = await request(app).get('/api/agent/tools').set('Authorization', `Bearer ${token}`);
  expect(r.status).toBe(200);
  return (r.body as Array<{ name: string }>).map((t) => t.name);
}

/** The app's own HTTP API at /api/inventory/<path>, with a bot token (the "api" audit source). */
export function inventoryApi(token: string) {
  const at = (path: string) => `/api/inventory${path.replace(/^\/api/, '')}`;
  return {
    get: (path: string) => request(app).get(at(path)).set('Authorization', `Bearer ${token}`),
    post: (path: string, body: object) => request(app).post(at(path)).set('Authorization', `Bearer ${token}`).send(body),
    patch: (path: string, body: object) => request(app).patch(at(path)).set('Authorization', `Bearer ${token}`).send(body),
  };
}

// ---------- "Pre-existing rows never change": a fingerprint over the inventory schema ----------

export class Exclusions {
  private map = new Map<string, { column: string; ids: Set<string> }>();
  track(table: string, id: string, column = 'id') {
    if (!this.map.has(table)) this.map.set(table, { column, ids: new Set() });
    this.map.get(table)!.ids.add(id);
  }
  get(table: string) {
    return this.map.get(table);
  }
}

export async function inventoryTables(): Promise<string[]> {
  return (await pool.query("SELECT tablename FROM pg_tables WHERE schemaname='inventory' ORDER BY tablename")).rows.map((r) => r.tablename as string);
}

export async function fingerprint(table: string, omit?: { column: string; ids: Set<string> }) {
  if (!/^[a-z_]+$/.test(table)) throw new Error('Invalid catalog identifier');
  const where = omit?.ids.size ? ` WHERE "${omit.column}"::text <> ALL($1::text[])` : '';
  const result = await pool.query(
    `SELECT count(*)::int AS count, md5(coalesce(string_agg(row_to_json(t)::text, E'\\n' ORDER BY row_to_json(t)::text),'')) AS digest FROM inventory."${table}" t${where}`,
    omit?.ids.size ? [[...omit.ids]] : [],
  );
  return result.rows[0] as { count: number; digest: string };
}

/** Every inventory table's rows, for "this request wrote nothing" checks (the app's snapshotDev()). */
export async function snapshotInventory() {
  const out: Record<string, { count: number; digest: string }> = {};
  for (const table of await inventoryTables()) out[table] = await fingerprint(table);
  return out;
}
