import { it } from 'vitest';
import assert from 'node:assert/strict';
import { z } from 'zod';
import type { Principal } from '../../server/access/permissions';
import { visibleTools, type ToolContext } from '../../server/platform/mcp';
import { setProposalsContext } from '../../server/proposals';
import type { AppContext } from '../../server/proposals/context';
import '../../server/proposals/tools';

const p = { via: 'token', userId: 'fixture', name: 'Fixture', isAdmin: false, roleName: 'Fixture', roleId: 'test', email: 'fixture@example.invalid', access: { proposals: 'manage', crm: 'view' }, scopes: ['proposals:write', 'crm:read'] } as Principal;
const tool = (name: string, actor = p) => visibleTools(actor).find(t => t.name === 'proposals_' + name);

it('requires the correct module rights and scopes and rejects incidental writes', () => {
  const reader = { ...p, scopes: ['proposals:read'] };
  assert(tool('catalog_library', reader));
  assert(!tool('catalog_library_add', reader));
  assert(!tool('catalog_library_add', { ...p, access: { proposals: 'view' } }));
  assert(!tool('customer_search', reader));
  assert(!tool('client_link_preview', { ...p, scopes: ['proposals:read', 'crm:read'] }));
  assert(!tool('client_link_preview', { ...p, access: { proposals: 'edit', crm: 'manage' } }));
  assert(!tool('assets', { ...p, scopes: ['operations:read'] }));
  assert.equal(tool('catalog_library_add')?.access, 'write');
  const add = z.strictObject(tool('catalog_library_add')!.input);
  assert(!add.safeParse({ ids: ['unknown'] }).success);
  assert(!add.safeParse({ ids: ['sonos-amp'], samplePrices: {} }).success);
  assert(!z.strictObject(tool('catalog_import_preview')!.input).safeParse({ rows: [{ sku: 'test', priceCents: 1 }] }).success);
});

it('isolates the tenant, skips retries, previews without changes and excludes private fields', async () => {
  let saved: Record<string, unknown> | undefined;
  let writes = 0;
  const db = {
    transaction: (fn: () => Promise<unknown>) => fn(),
    prepare: (sql: string) => ({
      get(tenant: string | Record<string,unknown>) {
        if (typeof tenant !== 'string') {
          assert.match(sql, /RETURNING manufacturer_specs/);
          this.run(tenant);
          return { manufacturer_specs: {status:'pending'} };
        }
        assert.equal(tenant, 'protech');
        if (sql.includes('FROM tenants')) return { ok: 1 };
        if (sql.includes('COUNT')) return { n: saved ? 1 : 0 };
        return saved;
      },
      all(tenant: string) {
        assert.equal(tenant, 'protech');
        assert.match(sql, /tenant_id = \?/);
        if (sql.includes('FROM assets')) return [{ id: 'as_1', content_type: 'image/png', storage_key: 'private' }];
        if (sql.includes('FROM catalog_imports')) return [{ name: 'private', added: 1 }];
        if (sql.includes('FROM clients')) return [{ id: 'cl_1', name: 'Test', email: 'private' }];
        return saved ? [saved] : [];
      },
      run(row: Record<string, unknown>) {
        assert.match(sql, /INSERT INTO products/);
        assert.equal(row.tenant, 'protech');
        assert.equal(row.status, 'needs_price');
        writes++;
        saved = { ...row, labor_hours: 0, manufacturer: 'Control4', sku: 'Bond Bridge Driver', name: '=Example', image_url: '/api/assets/as_1', source_url: 'private' };
      },
    }),
  };
  const core = {
    select: () => ({ from: () => ({ where: () => [{ status: 'pending' }] }) }),
    execute: () => ({ rows: [{ id: 'c1', display_name: 'Test', phone: 'private' }] }),
  };
  const run = async (name: string, args = {}) => {
    const t = tool(name);
    assert(t?.strictInput);
    const schema = z.strictObject(t.input);
    z.toJSONSchema(schema, { io: 'input' });
    const result = await t.handler(schema.parse(args), { principal: p, db: core } as unknown as ToolContext);
    assert(!JSON.stringify(result).includes('private'));
    return JSON.parse(JSON.stringify(result));
  };
  setProposalsContext({ db, clock: { now: () => new Date() } } as unknown as AppContext);
  try {
    assert((await run('catalog_library', { missingOnly: true })).entries.length);
    const ids = ['sonos-amp'];
    const productId = (await run('catalog_library_add', { ids })).added[0].productId;
    assert.equal((await run('catalog_library_add', { ids })).skipped[0].productId, productId);
    const detail = await run('catalog_product', { productId });
    assert.equal(detail.assetId, 'as_1');
    assert.equal(detail.storedLaborHours, 0);
    assert.equal(detail.laborHours, 1);
    assert.equal(detail.laborHoursPerUnit, 1);
    assert.equal(detail.deviceLabor.programmingMinutes, 60);
    const csv = (await run('catalog_export')).csv;
    assert.match(csv, /'=Example/);
    assert.match(csv, /Quote Hours Per Unit,Quote Install Minutes,Quote Programming Minutes/);
    assert.match(csv, /,1,0,60\s*$/);
    assert.equal((await run('catalog_imports')).imports[0].added, 1);
    assert.equal((await run('catalog_import_preview', { rows: [{ sku: 'AMPG1US1BLK' }] })).results[0].productId, productId);
    assert.equal((await run('assets')).assets[0].authenticatedPath, '/api/proposals/assets/as_1');
    assert.equal((await run('customer_search', { query: 'Test' })).customers[0].id, 'c1');
    assert.equal((await run('client_link_preview')).clients[0].action, 'await_review');
    assert.equal(writes, 1);
  } finally {
    setProposalsContext(undefined);
  }
});
