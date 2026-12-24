import { sql } from 'drizzle-orm';
import request from 'supertest';
import { it, expect } from 'vitest';
import { baseLine } from '../../client/src/pages/proposals/lib/quoteView';
import { quoteStockByLine } from '../../client/src/pages/proposals/components/quote/useQuoteStock';
import { setProposalsContext } from '../../server/proposals';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

it('displays length for measured units only, preserving zero stock and skipping mismatched snapshots', () => {
  const cable = baseLine({ id: 'c1', name: 'Cable', productId: 'c', sku: 'CAT-6', quantity: 125.5 });
  const patch = baseLine({ id: 'p1', name: 'Patch cord 6 ft', productId: 'p', sku: 'PATCH-6' });
  const rows = quoteStockByLine(
    [
      cable,
      patch,
      { ...patch, id: 'p2', sku: 'PATCH-6+' },
      { ...patch, id: 'p3', model: 'Other' },
      { ...patch, id: 'p4', kind: 'labor' },
      { ...patch, id: 'p5', manufacturer: 'Other' },
    ],
    [
      { productId: 'c', sku: 'cat-6', manufacturer: '', model: '', unit: 'ft' },
      { productId: 'p', sku: 'PATCH-6', manufacturer: '', model: '', unit: 'Each', available: 0 },
    ],
  );
  expect(rows.size).toBe(2);
  expect(rows.get('c1')).toEqual({ unit: 'ft', length: '125.5 ft' });
  expect(rows.get('p1')).toEqual({ unit: 'Each', available: 0 });
});

it('reads unique warehouse balances only with both permissions and excludes held or ambiguous stock', async () => {
  await resetDb();
  setProposalsContext(undefined);
  const admin = await createUser({ email: 'owner@example.test', role: 'admin' });
  const session = await loggedIn(admin.email);
  const revision = async () => (await session.get('/api/proposals/workspace').expect(200)).body.revision;
  const before = await revision();
  await db.execute(sql`
    insert into proposals.tenants(id,name,company,created_at,updated_at) values ('other','Other','{}','','');
    insert into proposals.products(id,tenant_id,name,sku,sku_norm,manufacturer_norm,unit,pricing_status,search_text,created_at,updated_at)
    values ('speaker','protech','Speaker','SP','sp','','ea','verified','','',''),
      ('pair','protech','Speaker','PAIR','pair','','Pair','verified','','',''),
      ('cable','protech','Cable','CAT6','cat6','','ea','verified','','',''),
      ('variant','protech','Other item','SP+','sp+','a','ea','verified','','',''),
      ('variant2','protech','Other item','SP+','sp+','b','ea','verified','','',''),
      ('conflict','protech','Other item','X','x','','ea','verified','','',''),
      ('private','other','Private','P','p','','ea','verified','','','');
    with c as (insert into core.products(name,sell_unit) values('Cable','ft') returning id)
      update proposals.products set core_product_id=c.id from c where proposals.products.id='cable';
    insert into inventory.locations(id,name) values ('wh','Warehouse'),('held','Projects');
    insert into inventory.folders(id,name,location_id) values ('shelf','Shelf','wh'),('reserved','Reserved','held');
    insert into inventory.items(folder_id,name,category,quantity,barcode) values
      ('shelf','Speaker','device',5,'SP'), ('shelf','Speaker','device',1,'sp'), ('shelf','Speaker','device',7,'SP+'),
      ('shelf','Speaker','device',7,null), ('shelf','Speaker','device',7,'PAIR'), ('reserved','Speaker','device',7,'SP'),
      ('shelf','Receiver','device',3,'X'), ('shelf','Subwoofer','device',4,'X');
    insert into projects.projects(id,name) values ('job','Private project');
    insert into projects.items(project_id,item_name,model_part_sku,qty_required,last_updated_status_1)
      values ('job','Speaker','SP',2,'Inventory');
  `);
  const path = '/api/agent/tools/proposals_quote_stock';
  const productIds = ['speaker', 'pair', 'variant', 'private', 'missing', 'cable', 'conflict', 'speaker'];
  const input = { productIds, includeInventory: true };
  const { result } = (await session.post(path).send(input).expect(200)).body;
  expect(result.map((r: { productId: string }) => r.productId)).toEqual(['cable', 'conflict', 'pair', 'speaker', 'variant']);
  expect(result[0].unit).toBe('ft');
  expect(result.filter((r: object) => 'available' in r)).toEqual([
    { productId: 'speaker', sku: 'SP', manufacturer: '', model: '', unit: 'ea', available: 4 },
  ]);
  expect((await session.post(path).send({ productIds }).expect(200)).text).not.toContain('available');
  const asToken = async (scopes: string[]) => {
    const token = (await session.post('/api/admin/tokens').send({ name: 'Fixture', userId: admin.id, scopes }).expect(201)).body.token;
    return request(app)
      .post(path)
      .set('Authorization', 'Bearer ' + token)
      .send(input);
  };
  const scoped = await asToken(['proposals:read']);
  expect(scoped.status).toBe(200);
  expect(scoped.text).not.toContain('available');
  expect((await asToken(['inventory:read'])).status).toBe(403);
  expect((await asToken(['proposals:read', 'inventory:read'])).body.result).toEqual(result);
  await session
    .post(path)
    .send({ ...input, reserve: true })
    .expect(400);
  expect(await revision()).toBe(before);
});
